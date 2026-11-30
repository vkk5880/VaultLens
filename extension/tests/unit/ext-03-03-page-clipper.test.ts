// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { EXTENSION_MESSAGE_SCHEMA_VERSION } from '../../src/contracts/messages';
import {
  handleClipExtractionRequest,
  installOnDemandPageClipper,
  type PageClipperRuntime,
} from '../../src/content/page-clipper';

function createTestDoc(html: string, url = 'https://docs.example.com/post?token=secret'): Document {
  const doc = document.implementation.createHTMLDocument('Page Clipper Test');
  doc.documentElement.innerHTML = html;
  Object.defineProperty(doc, 'URL', {
    value: url,
    configurable: true,
  });
  return doc;
}

describe('EXT03.03 on-demand activeTab page-clipper entrypoint', () => {
  it('dispatches EXTRACT_ACTIVE_PAGE and EXTRACT_ACTIVE_TABLES cleanly', () => {
    const doc = createTestDoc(`
      <body>
        <article>
          <h1>Clipped Article</h1>
          <p>Clean markdown paragraph.</p>
          <table>
            <thead><tr><th>Item</th><th>Amount</th></tr></thead>
            <tbody>
              <tr><td>Alpha</td><td>100</td></tr>
              <tr><td>Beta</td><td>200</td></tr>
            </tbody>
          </table>
        </article>
      </body>
    `);

    const pageRes = handleClipExtractionRequest(
      {
        schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
        type: 'EXTRACT_ACTIVE_PAGE',
        intent: 'save-note',
      },
      doc,
      window,
    );
    expect(pageRes.ok).toBe(true);
    if (pageRes.ok) {
      expect(pageRes.payload.kind).toBe('article-markdown');
      expect(pageRes.payload.sourceUrl).toBe('https://docs.example.com/post');
      expect(pageRes.payload.content).toContain('# Clipped Article');
    }

    const tableRes = handleClipExtractionRequest(
      {
        schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
        type: 'EXTRACT_ACTIVE_TABLES',
        intent: 'analyze-csv',
        tableIndex: 0,
      },
      doc,
      window,
    );
    expect(tableRes.ok).toBe(true);
    if (tableRes.ok && 'tables' in tableRes && tableRes.payload.kind === 'table-csv') {
      expect(tableRes.payload.rowCount).toBe(2);
      expect(tableRes.payload.columnCount).toBe(2);
      expect(tableRes.tables).toHaveLength(1);
    }
  });

  it('handles EXTRACT_ACTIVE_SELECTION with empty-selection failure by default and optional article fallback', () => {
    document.head.innerHTML = '<title>Selection Host</title>';
    document.body.innerHTML = '<article><p id="p1">First sentence. Second sentence.</p></article>';
    Object.defineProperty(document, 'URL', {
      value: 'https://example.com/sel',
      configurable: true,
    });

    const selection = window.getSelection();
    selection?.removeAllRanges();

    const emptyRes = handleClipExtractionRequest(
      {
        schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
        type: 'EXTRACT_ACTIVE_SELECTION',
      },
      document,
      window,
    );
    expect(emptyRes).toEqual({ ok: false, errorCode: 'EMPTY_SELECTION' });

    const fallbackRes = handleClipExtractionRequest(
      {
        schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
        type: 'EXTRACT_ACTIVE_SELECTION',
        intent: 'ask-chat',
      },
      document,
      window,
      { fallbackToArticle: true },
    );
    expect(fallbackRes.ok).toBe(true);
    if (fallbackRes.ok) {
      expect(fallbackRes.payload.kind).toBe('article-markdown');
      expect(fallbackRes.payload.intent).toBe('ask-chat');
    }

    const range = document.createRange();
    range.selectNodeContents(document.getElementById('p1')!);
    selection?.addRange(range);

    const activeSelRes = handleClipExtractionRequest(
      {
        schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
        type: 'EXTRACT_ACTIVE_SELECTION',
        intent: 'ask-chat',
      },
      document,
      window,
    );
    expect(activeSelRes.ok).toBe(true);
    if (activeSelRes.ok) {
      expect(activeSelRes.payload.kind).toBe('selection');
      expect(activeSelRes.payload.content).toContain('First sentence.');
    }
    selection?.removeAllRanges();
  });

  it('rejects restricted origins and invalid messages fail-closed', () => {
    const restrictedDoc = createTestDoc('<body><p>Settings</p></body>', 'chrome://settings');
    for (const badUrl of [
      'chrome://settings',
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html',
      'edge://settings',
      'about:blank',
      'file:///etc/passwd',
    ]) {
      Object.defineProperty(restrictedDoc, 'URL', { value: badUrl, configurable: true });
      const res = handleClipExtractionRequest(
        {
          schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
          type: 'EXTRACT_ACTIVE_PAGE',
        },
        restrictedDoc,
        window,
      );
      expect(res).toEqual({ ok: false, errorCode: 'RESTRICTED_ORIGIN' });
    }

    const okDoc = createTestDoc('<body><p>Ok</p></body>', 'https://example.com/ok');
    expect(handleClipExtractionRequest({ type: 'EXTRACT_ACTIVE_PAGE' }, okDoc, window)).toEqual({
      ok: false,
      errorCode: 'INVALID_MESSAGE',
    });
    expect(
      handleClipExtractionRequest(
        { schemaVersion: 1, type: 'VAULT_LOCK_NOW' },
        okDoc,
        window,
      ),
    ).toEqual({
      ok: false,
      errorCode: 'INVALID_MESSAGE',
    });
  });

  it('installs chrome.runtime.onMessage listener idempotently across repeated executeScript injections', () => {
    const listeners: Array<(msg: unknown, sender: unknown, sendResponse: (r: unknown) => void) => unknown> = [];
    const mockRuntime: PageClipperRuntime = {
      onMessage: {
        addListener: vi.fn(listener => {
          listeners.push(listener);
        }),
      },
    };
    const hostTarget: Record<string, unknown> = {};
    const doc = createTestDoc('<body><article><h1>Hello</h1><p>World</p></article></body>');

    const first = installOnDemandPageClipper({
      runtime: mockRuntime,
      host: hostTarget,
      doc,
      win: window,
    });
    const second = installOnDemandPageClipper({
      runtime: mockRuntime,
      host: hostTarget,
      doc,
      win: window,
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(mockRuntime.onMessage.addListener).toHaveBeenCalledTimes(1);
    expect(listeners).toHaveLength(1);
    expect(Object.keys(hostTarget)).toHaveLength(0);

    const sendResponse = vi.fn();
    listeners[0]?.(
      {
        schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
        type: 'EXTRACT_ACTIVE_PAGE',
      },
      {},
      sendResponse,
    );

    expect(sendResponse).toHaveBeenCalledTimes(1);
    const responseArg = sendResponse.mock.calls[0]?.[0] as { ok: boolean; payload?: { kind: string } };
    expect(responseArg.ok).toBe(true);
    expect(responseArg.payload?.kind).toBe('article-markdown');
  });
});
