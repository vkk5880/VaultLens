// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  UiBanner,
  UiEmptyState,
  UiMenu,
  UiProgress,
  UiSkeleton,
  UiToastStatus,
} from '../../src/components/UiFeedback';
import { UiButton } from '../../src/components/UiButton';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CONTROLS_CSS_PATH = resolve('src/components/ui-controls.css');

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    rerender: (next: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(next);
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

describe('UI-02.05 menus, notifications and empty states', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('UiMenu opens via keyboard/click, navigates enabled items with ArrowDown/ArrowUp/Home/End, closes on Escape/outside-click, and restores focus', () => {
    const onSaveDraft = vi.fn();
    const onSaveWithoutAi = vi.fn();
    const onDisabled = vi.fn();

    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement('button', { type: 'button', 'data-testid': 'outside-btn' }, 'Outside'),
        createElement(UiMenu, {
          label: 'Draft actions',
          items: [
            { id: 'draft', label: 'Save draft', onSelect: onSaveDraft },
            {
              id: 'cloud',
              label: 'Send to cloud',
              disabled: true,
              disabledReason: 'Device Only active',
              onSelect: onDisabled,
            },
            { id: 'save-only', label: 'Save message without AI', onSelect: onSaveWithoutAi },
          ],
        }),
      ),
    );

    try {
      const trigger = view.host.querySelector('button[aria-haspopup="menu"]') as HTMLButtonElement;
      expect(trigger).not.toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(view.host.querySelector('[role="menu"]')).toBeNull();

      // Open via ArrowDown on trigger
      act(() => {
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      });

      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const menu = view.host.querySelector('[role="menu"]') as HTMLElement;
      expect(menu).not.toBeNull();

      const items = Array.from(menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      expect(items).toHaveLength(3);
      expect(document.activeElement).toBe(items[0]);
      expect(items[1]?.getAttribute('aria-disabled')).toBe('true');
      expect(menu.textContent).toContain('Device Only active');

      // ArrowDown skips disabled item[1] and lands on item[2]
      act(() => {
        items[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(items[2]);

      // Home returns to item[0]
      act(() => {
        items[2]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(items[0]);

      // End goes to item[2]
      act(() => {
        items[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(items[2]);

      // ArrowUp returns to item[0]
      act(() => {
        items[2]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(items[0]);

      // Disabled item click does not fire
      act(() => {
        items[1]?.click();
      });
      expect(onDisabled).not.toHaveBeenCalled();

      // Escape closes menu and restores trigger focus
      act(() => {
        menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(view.host.querySelector('[role="menu"]')).toBeNull();
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.activeElement).toBe(trigger);

      // Reopen via click and close on outside mousedown
      act(() => {
        trigger.click();
      });
      expect(view.host.querySelector('[role="menu"]')).not.toBeNull();
      const outside = view.host.querySelector('[data-testid="outside-btn"]') as HTMLElement;
      act(() => {
        outside.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      expect(view.host.querySelector('[role="menu"]')).toBeNull();

      // Selecting an item invokes callback and closes menu
      act(() => {
        trigger.click();
      });
      const reopenedItem = view.host.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[0]!;
      act(() => {
        reopenedItem.click();
      });
      expect(onSaveDraft).toHaveBeenCalledTimes(1);
      expect(view.host.querySelector('[role="menu"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('UiProgress renders exact percentage only when finite [0..1] value is supplied and indeterminate otherwise', () => {
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiProgress, { label: 'Downloading model', value: 0.42 }),
        createElement(UiProgress, { label: 'Preparing offline shell' }),
        createElement(UiProgress, { label: 'Invalid progress', value: Number.NaN }),
        createElement(UiProgress, { label: 'Out of range progress', value: 1.5 }),
      ),
    );

    try {
      const blocks = Array.from(view.host.querySelectorAll('.vl-progress'));
      expect(blocks).toHaveLength(4);

      const detBar = blocks[0]!.querySelector('progress')!;
      expect(detBar.getAttribute('value')).toBe('0.42');
      expect(blocks[0]!.textContent).toContain('42%');

      for (const idx of [1, 2, 3]) {
        const bar = blocks[idx]!.querySelector('progress')!;
        expect(bar.getAttribute('value')).toBeNull();
        expect(blocks[idx]!.textContent).not.toContain('%');
      }
    } finally {
      view.unmount();
    }
  });

  it('UiBanner uses role="alert" for danger, UiToastStatus uses polite status, and UiEmptyState / UiSkeleton honor design tokens and reduced motion', () => {
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiBanner, {
          tone: 'danger',
          title: 'Policy denial',
          message: 'Cloud dispatch blocked while Device Only is active.',
        }),
        createElement(UiBanner, {
          tone: 'warning',
          message: 'Index rebuild in progress.',
        }),
        createElement(UiToastStatus, {
          message: 'Draft saved.',
          tone: 'privacy',
        }),
        createElement(UiSkeleton, { lines: 2 }),
        createElement(UiEmptyState, {
          icon: 'note',
          title: 'No saved notes',
          description: 'Save a completed chat response or capture knowledge locally.',
          primaryAction: createElement(UiButton, { variant: 'primary' }, 'Add knowledge'),
        }),
      ),
    );

    try {
      const alerts = view.host.querySelectorAll('[role="alert"]');
      expect(alerts).toHaveLength(1);
      expect(alerts[0]?.textContent).toContain('Policy denial');

      const toast = view.host.querySelector('[role="status"][aria-live="polite"]');
      expect(toast).not.toBeNull();
      expect(toast?.textContent).toBe('Draft saved.');

      expect(view.host.querySelectorAll('.vl-skeleton__line')).toHaveLength(2);
      expect(view.host.querySelector('.vl-empty')?.textContent).toContain('No saved notes');

      const css = readFileSync(CONTROLS_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-menu');
      expect(css).toContain('.vl-banner--danger');
      expect(css).toContain('.vl-skeleton');
      expect(css).toContain('.vl-empty');

      // Verify reduced motion block disables continuous pulse/spin animations
      const reducedBlock = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'));
      expect(reducedBlock).toContain('.vl-skeleton__line');
      expect(reducedBlock).toContain('animation: none');
      expect(css).not.toMatch(/\.vl-toast-status--empty\s*\{\s*display:\s*none/);
    } finally {
      view.unmount();
    }
  });
});
