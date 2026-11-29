// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SyncConflictReview } from '../../src/components/SyncConflictReview';
import type { ConflictPreview } from '../../src/core/sync/conflict-review';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SYNC_CSS_PATH = resolve('src/components/sync.css');

const samplePreview: ConflictPreview = {
  tier: 'NORMAL',
  current: JSON.stringify(
    { title: 'Server canonical note', fields: { text: 'Server decrypted text' } },
    null,
    2,
  ),
  other: JSON.stringify(
    { title: 'Conflicting local note', fields: { text: 'Conflicting decrypted text' } },
    null,
    2,
  ),
};

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-13.07 conflict review', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('renders Current server payload and Conflicting payload in read-only monospace panes and emits exact current/other ConflictChoice', () => {
    const onChoose = vi.fn();
    const view = renderIntoBody(
      createElement(SyncConflictReview, {
        preview: samplePreview,
        onChoose,
      }),
    );

    try {
      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dialog).not.toBeNull();
      expect(dialog.className).toContain('vl-overlay-dialog--wide');
      expect(dialog.textContent).toContain('Review encrypted sync conflict');
      expect(dialog.textContent).toMatch(
        /new local revision is staged;\s*nothing is automatically uploaded/i,
      );

      const readOnlyPanes = Array.from(
        dialog.querySelectorAll<HTMLTextAreaElement>('textarea[readonly]'),
      );
      expect(readOnlyPanes).toHaveLength(2);
      expect(readOnlyPanes[0]?.value).toBe(samplePreview.current);
      expect(readOnlyPanes[1]?.value).toBe(samplePreview.other);
      expect(readOnlyPanes[0]?.className).toContain('vl-sync-conflict-pane');

      const useCurrentBtn = Array.from(dialog.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Use current server revision'),
      ) as HTMLButtonElement;
      const useOtherBtn = Array.from(dialog.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Use conflicting revision'),
      ) as HTMLButtonElement;

      expect(useCurrentBtn).toBeDefined();
      expect(useOtherBtn).toBeDefined();

      act(() => {
        useCurrentBtn.click();
      });
      expect(onChoose).toHaveBeenLastCalledWith({ kind: 'current' });

      act(() => {
        useOtherBtn.click();
      });
      expect(onChoose).toHaveBeenLastCalledWith({ kind: 'other' });

      const css = readFileSync(SYNC_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-sync-conflict-grid');
      expect(css).toContain('@media (min-width: 768px)');
      expect(css).toContain('overflow-wrap: anywhere');
    } finally {
      view.unmount();
      expect(document.body.innerHTML).not.toContain('Server decrypted text');
      expect(document.body.innerHTML).not.toContain('Conflicting decrypted text');
    }
  });

  it('validates Manual merge JSON (maxLength=262144), showing role="alert" on invalid JSON and emitting manual payload when valid', () => {
    const onChoose = vi.fn();
    const view = renderIntoBody(
      createElement(SyncConflictReview, {
        preview: samplePreview,
        onChoose,
      }),
    );

    try {
      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      const manualToggle = Array.from(dialog.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Manual merge'),
      ) as HTMLButtonElement;
      expect(manualToggle).toBeDefined();

      act(() => {
        manualToggle.click();
      });

      const editor = dialog.querySelector(
        'textarea[name="payload"]',
      ) as HTMLTextAreaElement;
      expect(editor).not.toBeNull();
      expect(editor.maxLength).toBe(262144);
      expect(editor.value).toBe(samplePreview.other);

      const setter = Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        'value',
      )?.set;

      // Submit invalid JSON -> role="alert" and onChoose NOT called
      act(() => {
        setter?.call(editor, '{ broken json');
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        dialog.querySelector('form')?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });

      const alert = dialog.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      expect(onChoose).not.toHaveBeenCalled();

      // Submit valid JSON object -> emits { kind: 'manual', payload }
      const mergedPayload = {
        title: 'Manually merged note',
        tags: ['merged'],
        fields: { text: 'Combined verified revision' },
      };
      act(() => {
        setter?.call(editor, JSON.stringify(mergedPayload));
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      });
      act(() => {
        dialog.querySelector('form')?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });

      expect(onChoose).toHaveBeenCalledTimes(1);
      expect(onChoose).toHaveBeenCalledWith({
        kind: 'manual',
        payload: mergedPayload,
      });
    } finally {
      view.unmount();
    }
  });

  it('emits null and clears decrypted conflict payloads from DOM on Cancel conflict review and Escape', () => {
    const onChooseCancel = vi.fn();
    const view1 = renderIntoBody(
      createElement(SyncConflictReview, {
        preview: samplePreview,
        onChoose: onChooseCancel,
      }),
    );

    try {
      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      const cancelBtn = Array.from(dialog.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Cancel conflict review'),
      ) as HTMLButtonElement;
      expect(cancelBtn).toBeDefined();

      act(() => {
        cancelBtn.click();
      });

      expect(onChooseCancel).toHaveBeenCalledTimes(1);
      expect(onChooseCancel).toHaveBeenCalledWith(null);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(document.body.innerHTML).not.toContain('Server decrypted text');
      expect(document.body.innerHTML).not.toContain('Conflicting decrypted text');
    } finally {
      view1.unmount();
    }

    const onChooseEscape = vi.fn();
    const view2 = renderIntoBody(
      createElement(SyncConflictReview, {
        preview: samplePreview,
        onChoose: onChooseEscape,
      }),
    );

    try {
      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dialog).not.toBeNull();

      act(() => {
        dialog.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      });

      expect(onChooseEscape).toHaveBeenCalledTimes(1);
      expect(onChooseEscape).toHaveBeenCalledWith(null);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(document.body.innerHTML).not.toContain('Server decrypted text');
      expect(document.body.innerHTML).not.toContain('Conflicting decrypted text');
    } finally {
      view2.unmount();
    }
  });
});
