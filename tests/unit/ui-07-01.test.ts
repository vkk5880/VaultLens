// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  browserQuery,
  defaultBrowserFilters,
  KnowledgeBrowser,
  type BrowserFilters,
} from '../../src/components/KnowledgeBrowser';
import { searchIntent } from '../../src/core/knowledge/search-filters';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    rerender: (nextNode: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(nextNode);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-07.01 knowledge search and filters', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('preserves canonical browserQuery semantics and never exposes secret in kind options', () => {
    const query = searchIntent.parse(
      browserQuery('tax receipt', {
        ...defaultBrowserFilters,
        kind: 'receipt',
        from: '2026-01-01',
        before: '2026-03-01',
        egress: 'CIPHERTEXT_ONLY',
      }),
    );
    expect(query.text).toBe('tax receipt');
    expect(query.kinds).toEqual(['receipt']);
    expect(query.updatedFrom).toBe('2026-01-01T00:00:00.000Z');
    expect(query.updatedBefore).toBe('2026-03-01T00:00:00.000Z');
    expect(query.egress).toBe('CIPHERTEXT_ONLY');

    const view = renderIntoBody(
      createElement(KnowledgeBrowser, {
        query: '',
        filters: defaultBrowserFilters,
        onQuery: vi.fn(),
        onFilters: vi.fn(),
        onSearch: vi.fn(),
        onReset: vi.fn(),
      }),
    );

    try {
      const kindSelect = view.host.querySelector<HTMLSelectElement>('select[aria-label="Kind"], select');
      expect(kindSelect).not.toBeNull();
      const optionValues = Array.from(view.host.querySelectorAll('option')).map(o => o.value);
      expect(optionValues).not.toContain('secret');
      expect(optionValues).toContain('note');
      expect(optionValues).toContain('fact');
      expect(optionValues).toContain('dataset');
      expect(optionValues).toContain('chat');

      const searchInput = view.host.querySelector<HTMLInputElement>('input[type="search"]');
      expect(searchInput).not.toBeNull();
      expect(searchInput?.maxLength).toBe(512);
    } finally {
      view.unmount();
    }
  });

  it('focuses search input on "/" when idle on body, but never hijacks input, textarea, select, or .cm-editor', () => {
    const view = renderIntoBody(
      createElement(KnowledgeBrowser, {
        query: '',
        filters: defaultBrowserFilters,
        onQuery: vi.fn(),
        onFilters: vi.fn(),
        onSearch: vi.fn(),
        onReset: vi.fn(),
      }),
    );

    const externalInput = document.createElement('input');
    const externalTextarea = document.createElement('textarea');
    const externalSelect = document.createElement('select');
    const cmEditor = document.createElement('div');
    cmEditor.className = 'cm-editor';
    const cmContent = document.createElement('div');
    cmContent.tabIndex = 0;
    cmEditor.appendChild(cmContent);

    document.body.append(externalInput, externalTextarea, externalSelect, cmEditor);

    try {
      const searchInput = view.host.querySelector<HTMLInputElement>('input[type="search"]')!;
      expect(searchInput).not.toBeNull();

      // Idle focus on body -> "/" focuses search input
      (document.activeElement as HTMLElement | null)?.blur();
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(searchInput);

      // Focus inside input, textarea, select, and .cm-editor -> "/" must NOT steal focus
      for (const el of [externalInput, externalTextarea, externalSelect, cmContent]) {
        el.focus();
        expect(document.activeElement).toBe(el);
        const evt = new KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true });
        act(() => {
          el.dispatchEvent(evt);
        });
        expect(document.activeElement).toBe(el);
        expect(evt.defaultPrevented).toBe(false);
      }
    } finally {
      view.unmount();
    }
  });

  it('surfaces inline validation feedback for reversed UTC dates and blocks invalid search submit', () => {
    const onSearch = vi.fn();
    const reversed: BrowserFilters = {
      ...defaultBrowserFilters,
      from: '2026-02-01',
      before: '2026-01-01',
    };

    const view = renderIntoBody(
      createElement(KnowledgeBrowser, {
        query: 'budget',
        filters: reversed,
        onQuery: vi.fn(),
        onFilters: vi.fn(),
        onSearch,
        onReset: vi.fn(),
      }),
    );

    try {
      const invalidControls = view.host.querySelectorAll('[aria-invalid="true"]');
      expect(invalidControls.length).toBeGreaterThan(0);
      expect(view.host.textContent).toContain('UTC');

      const form = view.host.querySelector('form')!;
      act(() => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      expect(onSearch).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('renders removable active filter chips and wires Clear search and Reset filters', () => {
    const onQuery = vi.fn();
    const onFilters = vi.fn();
    const onReset = vi.fn();
    const activeFilters: BrowserFilters = {
      kind: 'note',
      from: '2026-01-01',
      before: '2026-02-01',
      egress: 'NEVER',
    };

    const view = renderIntoBody(
      createElement(KnowledgeBrowser, {
        query: 'alpha',
        filters: activeFilters,
        onQuery,
        onFilters,
        onSearch: vi.fn(),
        onReset,
      }),
    );

    try {
      const clearBtn = view.host.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]');
      expect(clearBtn).not.toBeNull();
      act(() => {
        clearBtn!.click();
      });
      expect(onQuery).toHaveBeenCalledWith('');

      const removeKindBtn = view.host.querySelector<HTMLButtonElement>('button[aria-label="Remove kind filter"]');
      expect(removeKindBtn).not.toBeNull();
      act(() => {
        removeKindBtn!.click();
      });
      expect(onFilters).toHaveBeenCalledWith({ ...activeFilters, kind: 'all' });

      const resetBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Reset filters',
      )!;
      expect(resetBtn).not.toBeUndefined();
      act(() => {
        resetBtn.click();
      });
      expect(onReset).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });
});
