// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  MAX_TEXT_CLIP_UTF8_BYTES,
  measureUtf8Bytes,
} from '../../src/contracts/clip-payload';
import {
  extractArticleMarkdown,
  extractSelectionMarkdown,
} from '../../src/content/article-extractor';

function createHtmlDocument(html: string, url = 'https://docs.example.com/guide?token=secret#frag'): Document {
  const doc = document.implementation.createHTMLDocument('VaultLens Test Article');
  doc.documentElement.innerHTML = html;
  Object.defineProperty(doc, 'URL', {
    value: url,
    configurable: true,
  });
  return doc;
}

describe('EXT03.01 privacy-first selection & article Markdown extractor', () => {
  it('prioritizes <article> over nav/footer/aside and converts semantic HTML to clean Markdown without mutating DOM', () => {
    const doc = createHtmlDocument(`
      <head><title>  Architecture   Overview  </title></head>
      <body>
        <nav><a href="https://docs.example.com/home">Home Nav</a></nav>
        <aside>Sidebar Ads</aside>
        <main>
          <p>Main wrapper noise outside article.</p>
          <article>
            <h1>Vault Architecture</h1>
            <p>Local-first with <strong>AES-256-GCM</strong> and <em>zero</em> cloud egress.</p>
            <ul>
              <li>Step one</li>
              <li>Step two
                <ol>
                  <li>Nested A</li>
                  <li>Nested B</li>
                </ol>
              </li>
            </ul>
            <blockquote>Zero-knowledge by default.</blockquote>
            <pre><code class="language-ts">const ok = true;\nconsole.log(ok);</code></pre>
            <p>Read <a href="/security/spec">the spec</a> and inline <code>encrypt()</code>.</p>
          </article>
        </main>
        <footer>Copyright 2026</footer>
      </body>
    `);

    const beforeHtml = doc.body.innerHTML;
    const result = extractArticleMarkdown(doc, 'https://docs.example.com/guide?token=secret#frag');

    expect(doc.body.innerHTML).toBe(beforeHtml);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.payload.kind).toBe('article-markdown');
    expect(result.payload.intent).toBe('save-note');
    expect(result.payload.sourceTitle).toBe('Architecture Overview');
    expect(result.payload.sourceUrl).toBe('https://docs.example.com/guide');

    const md = result.payload.content;
    expect(md).toContain('# Vault Architecture');
    expect(md).toContain('**AES-256-GCM**');
    expect(md).toContain('*zero*');
    expect(md).toContain('- Step one');
    expect(md).toContain('1. Nested A');
    expect(md).toContain('> Zero-knowledge by default.');
    expect(md).toContain('```ts\nconst ok = true;\nconsole.log(ok);\n```');
    expect(md).toContain('[the spec](https://docs.example.com/security/spec)');
    expect(md).toContain('`encrypt()`');

    expect(md).not.toContain('Home Nav');
    expect(md).not.toContain('Copyright 2026');
    expect(md).not.toContain('Main wrapper noise');
  });

  it('falls back through [role="main"], <main>, highest text-density container, and body', () => {
    const roleMainDoc = createHtmlDocument(`
      <body>
        <nav>Skip Nav</nav>
        <div role="main"><h2>Role Main Title</h2><p>Primary role content.</p></div>
      </body>
    `);
    const roleResult = extractArticleMarkdown(roleMainDoc, 'https://example.com/a');
    expect(roleResult.ok).toBe(true);
    if (roleResult.ok) {
      expect(roleResult.payload.content).toContain('## Role Main Title');
      expect(roleResult.payload.content).not.toContain('Skip Nav');
    }

    const densityDoc = createHtmlDocument(`
      <body>
        <div class="rail"><a href="/a">A</a> <a href="/b">B</a></div>
        <section class="post-body">
          <h2>Dense Section</h2>
          <p>First long informative paragraph explaining local storage and privacy invariants in detail.</p>
          <p>Second informative paragraph explaining zero-egress execution without cloud dependencies.</p>
        </section>
      </body>
    `);
    const densityResult = extractArticleMarkdown(densityDoc, 'https://example.com/b');
    expect(densityResult.ok).toBe(true);
    if (densityResult.ok) {
      expect(densityResult.payload.content).toContain('## Dense Section');
      expect(densityResult.payload.content).toContain('First long informative paragraph');
    }
  });

  it('completely strips password inputs, credit card fields, textareas, scripts, styles, hidden, and aria-hidden elements', () => {
    const doc = createHtmlDocument(`
      <body>
        <article>
          <h1>Login &amp; Billing</h1>
          <p>Visible public text.</p>
          <form>
            <input type="password" value="hunter2-secret-pass" />
            <input type="text" autocomplete="cc-number" value="4111-1111-1111-1111" />
            <input type="hidden" value="csrf-secret-token" />
            <textarea>Secret user draft notes</textarea>
            <select><option selected>Private Account 999</option></select>
            <div contenteditable="true">Editable user secret</div>
            <div role="textbox">AriaTextboxSecret</div>
            <div inert>InertDialogSecret</div>
            <dialog>UnopenedDialogSecret</dialog>
            <div autocomplete="current-password">AutocompletePwSecret</div>
          </form>
          <p><a href="https://docs.example.com/item?token=leak123&page=2">Clean Link</a></p>
          <script>const apiSecret = "sk_live_999";</script>
          <style>.secret { color: red; }</style>
          <noscript>NoScriptSecret</noscript>
          <template><p>TemplateSecret</p></template>
          <iframe src="https://evil.example">IframeSecret</iframe>
          <svg><text>SvgSecret</text></svg>
          <canvas>CanvasSecret</canvas>
          <div hidden>HiddenAttributeSecret</div>
          <div aria-hidden="true">AriaHiddenSecret</div>
          <div style="display: none">DisplayNoneSecret</div>
          <div style="visibility: hidden">VisibilityHiddenSecret</div>
        </article>
      </body>
    `);

    const result = extractArticleMarkdown(doc, 'https://app.example.com/account');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const md = result.payload.content;
    expect(md).toContain('# Login & Billing');
    expect(md).toContain('Visible public text.');
    expect(md).toContain('[Clean Link](https://docs.example.com/item?page=2)');

    for (const secret of [
      'hunter2-secret-pass',
      '4111-1111-1111-1111',
      'csrf-secret-token',
      'Secret user draft notes',
      'Private Account 999',
      'Editable user secret',
      'AriaTextboxSecret',
      'InertDialogSecret',
      'UnopenedDialogSecret',
      'AutocompletePwSecret',
      'leak123',
      'sk_live_999',
      '.secret',
      'NoScriptSecret',
      'TemplateSecret',
      'IframeSecret',
      'SvgSecret',
      'CanvasSecret',
      'HiddenAttributeSecret',
      'AriaHiddenSecret',
      'DisplayNoneSecret',
      'VisibilityHiddenSecret',
    ]) {
      expect(md).not.toContain(secret);
    }
  });

  it('neutralizes javascript: and data: href/src attributes in links and images', () => {
    const doc = createHtmlDocument(`
      <body>
        <article>
          <p><a href="javascript:alert(1)">Click XSS</a></p>
          <p><a href="  JaVaScRiPt:void(0)">Whitespace XSS</a></p>
          <p><a href="data:text/html,<script>alert(1)</script>">Data Link</a></p>
          <p><img src="data:image/svg+xml,<svg/>" alt="Inline Diagram" /></p>
          <p><a href="https://safe.example.com/docs">Safe Link</a></p>
        </article>
      </body>
    `);

    const result = extractArticleMarkdown(doc, 'https://example.com/post');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const md = result.payload.content;
    expect(md).toContain('Click XSS');
    expect(md).toContain('Whitespace XSS');
    expect(md).toContain('Data Link');
    expect(md).toContain('[Safe Link](https://safe.example.com/docs)');
    expect(md).not.toMatch(/javascript:/i);
    expect(md).not.toMatch(/data:text\/html/i);
    expect(md).not.toMatch(/data:image\/svg\+xml/i);
  });

  it('enforces the 256 KB UTF-8 byte cap cleanly on paragraph/line boundaries even with multi-byte characters', () => {
    const paragraph = `Paragraph: ${'🔒'.repeat(400)} end.`;
    const repeats = Math.ceil((MAX_TEXT_CLIP_UTF8_BYTES + 20_000) / measureUtf8Bytes(`${paragraph}\n\n`));
    const bodyHtml = `<article>${Array.from({ length: repeats }, () => `<p>${paragraph}</p>`).join('')}</article>`;
    const doc = createHtmlDocument(`<body>${bodyHtml}</body>`);

    const result = extractArticleMarkdown(doc, 'https://example.com/large');
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(measureUtf8Bytes(result.payload.content)).toBeLessThanOrEqual(MAX_TEXT_CLIP_UTF8_BYTES);
    expect(result.payload.content.length).toBeGreaterThan(1000);
  });

  it('rejects non-http(s) URLs immediately before reading DOM text', () => {
    const doc = createHtmlDocument(`<body><article><p>Sensitive internal page</p></article></body>`);
    for (const badUrl of [
      'chrome://settings',
      'chrome-extension://abcdefghijklmnopabcdefghijklmnop/sidepanel.html',
      'edge://flags',
      'about:blank',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,hi',
    ]) {
      const result = extractArticleMarkdown(doc, badUrl);
      expect(result).toEqual({ ok: false, errorCode: 'RESTRICTED_ORIGIN' });
    }
  });

  it('extracts active DOM Selection as clean Markdown while stripping excluded descendants and rejecting empty selections', () => {
    document.head.innerHTML = '<title>Selected Page</title>';
    document.body.innerHTML = `
      <article>
        <h2 id="sel-start">Selected Heading</h2>
        <p>Selected <strong>important</strong> <a href="javascript:alert(1)">bad</a> and <a href="https://example.com/ok">good</a> text.</p>
        <input type="password" value="never-captured" />
        <span hidden id="sel-end">HiddenEnd</span>
      </article>
    `;
    Object.defineProperty(document, 'URL', {
      value: 'https://example.com/selection-page?api_key=leak',
      configurable: true,
    });

    const selection = window.getSelection();
    expect(selection).not.toBeNull();
    selection?.removeAllRanges();

    const emptyResult = extractSelectionMarkdown(document, window);
    expect(emptyResult).toEqual({ ok: false, errorCode: 'EMPTY_SELECTION' });

    const range = document.createRange();
    range.setStartBefore(document.getElementById('sel-start')!);
    range.setEndAfter(document.getElementById('sel-end')!);
    selection?.addRange(range);

    const beforeBody = document.body.innerHTML;
    const result = extractSelectionMarkdown(document, window, { intent: 'ask-chat' });

    expect(document.body.innerHTML).toBe(beforeBody);
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.payload.kind).toBe('selection');
    expect(result.payload.intent).toBe('ask-chat');
    expect(result.payload.sourceUrl).toBe('https://example.com/selection-page');
    expect(result.payload.content).toContain('## Selected Heading');
    expect(result.payload.content).toContain('**important**');
    expect(result.payload.content).toContain('[good](https://example.com/ok)');
    expect(result.payload.content).not.toContain('javascript:');
    expect(result.payload.content).not.toContain('never-captured');
    expect(result.payload.content).not.toContain('HiddenEnd');
    selection?.removeAllRanges();
  });
});
