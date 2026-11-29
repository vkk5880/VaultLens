// @vitest-environment jsdom
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownEditor } from '../../src/components/MarkdownEditor';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOOLBAR_LABELS = [
  'Heading',
  'Bold',
  'Italic',
  'Inline code',
  'Code block',
  'Bullet list',
  'Numbered list',
] as const;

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

function getToolbarButton(host: HTMLElement, label: string): HTMLButtonElement {
  const toolbar = host.querySelector('[role="toolbar"][aria-label="Markdown formatting"]');
  if (!toolbar) {
    throw new Error('Markdown formatting toolbar not found');
  }
  const btn = Array.from(toolbar.querySelectorAll<HTMLButtonElement>('button')).find(
    b => b.getAttribute('aria-label') === label || b.textContent?.trim() === label,
  );
  if (!btn) {
    throw new Error(`Toolbar button not found: ${label}`);
  }
  return btn;
}

describe('UI-09.01 Markdown note workspace', () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it('inserts local Markdown syntax for all 7 toolbar actions in textarea fallback without external URLs', () => {
    let latestValue = 'Selected phrase';

    function Harness() {
      const [val, setVal] = useState('Selected phrase');
      return createElement(MarkdownEditor, {
        value: val,
        onChange: next => {
          latestValue = next;
          setVal(next);
        },
        styleNonce: null,
        sessionKey: 1,
      });
    }

    const view = renderIntoBody(createElement(Harness));
    try {
      expect(view.host.querySelector('.cm-editor')).toBeNull();
      const toolbar = view.host.querySelector('[role="toolbar"][aria-label="Markdown formatting"]');
      expect(toolbar).not.toBeNull();

      // Verify all 7 expected local formatting controls exist and zero link/image buttons exist
      for (const label of TOOLBAR_LABELS) {
        expect(getToolbarButton(view.host, label)).toBeDefined();
      }
      const allToolbarText = toolbar!.textContent?.toLowerCase() ?? '';
      expect(allToolbarText).not.toContain('link');
      expect(allToolbarText).not.toContain('image');

      const textarea = view.host.querySelector('textarea') as HTMLTextAreaElement;
      expect(textarea).not.toBeNull();

      // Wrap selected word with Bold
      textarea.setSelectionRange(9, 15);
      act(() => {
        getToolbarButton(view.host, 'Bold').click();
      });
      expect(latestValue).toBe('Selected **phrase**');

      // Prefix current line with Heading when collapsed cursor is at start
      textarea.setSelectionRange(0, 0);
      act(() => {
        getToolbarButton(view.host, 'Heading').click();
      });
      expect(latestValue).toBe('# Selected **phrase**');

      // Wrap selection with Italic and Inline code
      textarea.setSelectionRange(2, 10);
      act(() => {
        getToolbarButton(view.host, 'Italic').click();
      });
      expect(latestValue).toBe('# *Selected* **phrase**');

      textarea.setSelectionRange(latestValue.length, latestValue.length);
      act(() => {
        getToolbarButton(view.host, 'Inline code').click();
      });
      expect(latestValue).toContain('`code`');

      // Code block, Bullet list, Numbered list
      act(() => {
        textarea.setSelectionRange(latestValue.length, latestValue.length);
        getToolbarButton(view.host, 'Code block').click();
      });
      expect(latestValue).toContain('```\ncode\n```');

      act(() => {
        textarea.setSelectionRange(0, 0);
        getToolbarButton(view.host, 'Bullet list').click();
      });
      expect(latestValue.startsWith('- ')).toBe(true);

      act(() => {
        textarea.setSelectionRange(0, 0);
        getToolbarButton(view.host, 'Numbered list').click();
      });
      expect(latestValue.startsWith('1. ')).toBe(true);
      expect(latestValue).not.toContain('http://');
      expect(latestValue).not.toContain('https://');
    } finally {
      view.unmount();
    }
  });

  it('applies formatting transactions in CodeMirror when styleNonce is present', () => {
    const changes: string[] = [];

    function Harness() {
      const [val, setVal] = useState('Local note');
      return createElement(MarkdownEditor, {
        value: val,
        onChange: next => {
          changes.push(next);
          setVal(next);
        },
        styleNonce: 'csp-nonce-123',
        sessionKey: 1,
      });
    }

    const view = renderIntoBody(createElement(Harness));
    try {
      expect(view.host.querySelector('.cm-editor')).not.toBeNull();
      expect(view.host.querySelector('textarea')).toBeNull();

      act(() => {
        getToolbarButton(view.host, 'Heading').click();
      });
      expect(changes.at(-1)).toBe('# Local note');
      expect(view.host.querySelector('.cm-content')?.textContent).toContain('# Local note');

      act(() => {
        getToolbarButton(view.host, 'Bold').click();
      });
      expect(changes.at(-1)).toContain('**');

      act(() => {
        getToolbarButton(view.host, 'Code block').click();
      });
      expect(changes.at(-1)).toContain('```');
    } finally {
      view.unmount();
    }
  });

  it('enforces the 131072 character LIMIT and disabled state in both CodeMirror and textarea modes', () => {
    const nearLimit = 'a'.repeat(131071);
    const onCmChange = vi.fn();
    const cmView = renderIntoBody(
      createElement(MarkdownEditor, {
        value: nearLimit,
        onChange: onCmChange,
        styleNonce: 'csp-nonce-limit',
        sessionKey: 1,
      }),
    );

    try {
      // Bold on empty selection needs '**bold**' (8 chars) -> 131079 > 131072 -> rejected
      act(() => {
        getToolbarButton(cmView.host, 'Bold').click();
        getToolbarButton(cmView.host, 'Heading').click();
      });
      expect(onCmChange).not.toHaveBeenCalled();

      // Disabled CodeMirror editor disables all formatting buttons
      cmView.rerender(
        createElement(MarkdownEditor, {
          value: 'Short text',
          onChange: onCmChange,
          disabled: true,
          styleNonce: 'csp-nonce-limit',
          sessionKey: 1,
        }),
      );
      for (const label of TOOLBAR_LABELS) {
        const btn = getToolbarButton(cmView.host, label);
        expect(btn.disabled).toBe(true);
        act(() => {
          btn.click();
        });
      }
      expect(onCmChange).not.toHaveBeenCalled();
    } finally {
      cmView.unmount();
    }

    const onFallbackChange = vi.fn();
    const fallbackView = renderIntoBody(
      createElement(MarkdownEditor, {
        value: nearLimit,
        onChange: onFallbackChange,
        styleNonce: null,
        sessionKey: 1,
      }),
    );

    try {
      act(() => {
        getToolbarButton(fallbackView.host, 'Code block').click();
        getToolbarButton(fallbackView.host, 'Numbered list').click();
      });
      expect(onFallbackChange).not.toHaveBeenCalled();

      fallbackView.rerender(
        createElement(MarkdownEditor, {
          value: 'Short fallback',
          onChange: onFallbackChange,
          disabled: true,
          styleNonce: null,
          sessionKey: 1,
        }),
      );
      for (const label of TOOLBAR_LABELS) {
        expect(getToolbarButton(fallbackView.host, label).disabled).toBe(true);
      }
    } finally {
      fallbackView.unmount();
    }
  });

  it('toggles split SafeMarkdown preview via button[aria-expanded] and resets to false on sessionKey change', () => {
    const view = renderIntoBody(
      createElement(MarkdownEditor, {
        value: '### Grounded Heading\n\nParagraph with **bold**.',
        onChange: vi.fn(),
        styleNonce: 'csp-nonce-preview',
        sessionKey: 10,
      }),
    );

    try {
      const previewToggle = view.host.querySelector(
        'button[aria-expanded]',
      ) as HTMLButtonElement | null;
      expect(previewToggle).not.toBeNull();
      expect(previewToggle!.getAttribute('aria-expanded')).toBe('false');
      expect(previewToggle!.textContent).toContain('Preview Markdown');
      expect(view.host.querySelector('[aria-label="Markdown preview"]')).toBeNull();

      act(() => {
        previewToggle!.click();
      });

      expect(previewToggle!.getAttribute('aria-expanded')).toBe('true');
      expect(previewToggle!.textContent).toContain('Hide preview');
      expect(view.host.querySelector('[aria-label="Markdown preview"]')).not.toBeNull();
      expect(view.host.querySelector('.vl-md-editor__panes--split')).not.toBeNull();
      expect(view.host.querySelector('.cm-editor')).not.toBeNull();

      // Incrementing sessionKey resets preview back to false
      view.rerender(
        createElement(MarkdownEditor, {
          value: '',
          onChange: vi.fn(),
          styleNonce: 'csp-nonce-preview',
          sessionKey: 11,
        }),
      );

      const resetToggle = view.host.querySelector(
        'button[aria-expanded]',
      ) as HTMLButtonElement | null;
      expect(resetToggle).not.toBeNull();
      expect(resetToggle!.getAttribute('aria-expanded')).toBe('false');
      expect(view.host.querySelector('[aria-label="Markdown preview"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });
});
