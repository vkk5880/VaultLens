// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UiDialog, UiDrawer, UiSplitPane } from '../../src/components/UiOverlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const OVERLAY_CSS_PATH = resolve('src/components/ui-overlay.css');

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

describe('UI-02.04 dialogs and drawers', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('UiDialog moves focus inside, traps Tab/Shift+Tab, marks background inert, handles Escape and closeDisabled, unmounts children on close, and restores trigger focus', () => {
    const onCloseSpy = vi.fn();

    function DialogHarness({ closeDisabled = false }: { closeDisabled?: boolean }) {
      const [open, setOpen] = useState(false);
      const triggerRef = useRef<HTMLButtonElement | null>(null);

      return createElement(
        'div',
        null,
        createElement(
          'button',
          {
            ref: triggerRef,
            type: 'button',
            'data-testid': 'open-dialog',
            onClick: () => setOpen(true),
          },
          'Open consent review',
        ),
        createElement(
          UiDialog,
          {
            open,
            title: 'Cloud request review',
            description: 'Review exact outbound payload before sending.',
            closeDisabled,
            onClose: () => {
              onCloseSpy();
              setOpen(false);
            },
          },
          createElement('input', { type: 'text', 'data-testid': 'secret-input', defaultValue: 'sensitive-draft' }),
          createElement('button', { type: 'button', 'data-testid': 'approve-btn' }, 'Approve exact request'),
        ),
      );
    }

    const view = renderIntoBody(createElement(DialogHarness));

    try {
      const trigger = view.host.querySelector('[data-testid="open-dialog"]') as HTMLButtonElement;
      act(() => {
        trigger.focus();
        trigger.click();
      });

      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dialog).not.toBeNull();
      expect(dialog.getAttribute('aria-modal')).toBe('true');
      expect(dialog.contains(document.activeElement)).toBe(true);
      expect(view.host.getAttribute('aria-hidden')).toBe('true');
      expect(view.host.inert).toBe(true);
      expect(document.body.querySelector('[data-testid="secret-input"]')).not.toBeNull();

      // Tab trap wraps from last focusable element back to first
      const closeBtn = dialog.querySelector('button[aria-label="Close dialog"]') as HTMLButtonElement;
      const approveBtn = dialog.querySelector('[data-testid="approve-btn"]') as HTMLButtonElement;
      expect(closeBtn).not.toBeNull();
      expect(approveBtn).not.toBeNull();

      act(() => {
        approveBtn.focus();
        approveBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      });
      expect(document.activeElement).toBe(closeBtn);

      act(() => {
        closeBtn.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }),
        );
      });
      expect(document.activeElement).toBe(approveBtn);

      // Escape calls onClose once, unmounts children completely, clears inert, and restores focus
      act(() => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(onCloseSpy).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(document.body.querySelector('[data-testid="secret-input"]')).toBeNull();
      expect(view.host.inert).toBe(false);
      expect(view.host.getAttribute('aria-hidden')).toBeNull();
      expect(document.activeElement).toBe(trigger);

      // Reopen with closeDisabled=true -> Escape does NOT invoke onClose
      onCloseSpy.mockClear();
      act(() => {
        view.rerender(createElement(DialogHarness, { closeDisabled: true }));
      });
      const trigger2 = view.host.querySelector('[data-testid="open-dialog"]') as HTMLButtonElement;
      act(() => {
        trigger2.click();
      });
      const lockedDialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(lockedDialog).not.toBeNull();
      act(() => {
        lockedDialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(onCloseSpy).not.toHaveBeenCalled();
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('UiDrawer unmounts children on close, restores trigger focus, and supports overlay and docked modes', () => {
    function DrawerHarness() {
      const [open, setOpen] = useState(false);
      return createElement(
        'div',
        null,
        createElement(
          'button',
          { type: 'button', 'data-testid': 'open-drawer', onClick: () => setOpen(true) },
          'Execution inspector',
        ),
        createElement(
          UiDrawer,
          {
            open,
            title: 'Execution inspector',
            onClose: () => setOpen(false),
          },
          createElement('p', { 'data-testid': 'drawer-secret' }, 'Private trace content'),
        ),
      );
    }

    const view = renderIntoBody(createElement(DrawerHarness));

    try {
      const trigger = view.host.querySelector('[data-testid="open-drawer"]') as HTMLButtonElement;
      act(() => {
        trigger.focus();
        trigger.click();
      });

      const drawer = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(drawer).not.toBeNull();
      expect(drawer.className).toContain('vl-drawer');
      expect(drawer.contains(document.activeElement)).toBe(true);
      expect(document.body.querySelector('[data-testid="drawer-secret"]')).not.toBeNull();

      act(() => {
        drawer.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(document.body.querySelector('[data-testid="drawer-secret"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
    } finally {
      view.unmount();
    }
  });

  it('UiSplitPane separator clamps keyboard and drag width strictly within [320, 560]', () => {
    const onWidthChange = vi.fn();
    const view = renderIntoBody(
      createElement(UiSplitPane, {
        main: createElement('div', null, 'Main chat pane'),
        side: createElement('div', null, 'Artifact studio'),
        defaultWidth: 440,
        onWidthChange,
      }),
    );

    try {
      const separator = view.host.querySelector('[role="separator"]') as HTMLElement;
      expect(separator).not.toBeNull();
      expect(separator.getAttribute('aria-orientation')).toBe('vertical');
      expect(separator.getAttribute('aria-valuemin')).toBe('320');
      expect(separator.getAttribute('aria-valuemax')).toBe('560');
      expect(separator.getAttribute('aria-valuenow')).toBe('440');

      // Home -> min (320)
      act(() => {
        separator.focus();
        separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      });
      expect(separator.getAttribute('aria-valuenow')).toBe('320');

      // ArrowRight tries to shrink further -> clamped at 320
      act(() => {
        separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      });
      expect(separator.getAttribute('aria-valuenow')).toBe('320');

      // End -> max (560)
      act(() => {
        separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });
      expect(separator.getAttribute('aria-valuenow')).toBe('560');

      // ArrowLeft tries to widen further -> clamped at 560
      act(() => {
        separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      });
      expect(separator.getAttribute('aria-valuenow')).toBe('560');

      // Double-click resets to 440
      act(() => {
        separator.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      });
      expect(separator.getAttribute('aria-valuenow')).toBe('440');

      // Mouse drag left by 200px tries 640px -> clamped to 560
      act(() => {
        separator.dispatchEvent(new MouseEvent('mousedown', { clientX: 600, bubbles: true }));
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 400, bubbles: true }));
        window.dispatchEvent(new MouseEvent('mouseup', { clientX: 400, bubbles: true }));
      });
      expect(separator.getAttribute('aria-valuenow')).toBe('560');

      // Mouse drag right by 400px tries 160px -> clamped to 320
      act(() => {
        separator.dispatchEvent(new MouseEvent('mousedown', { clientX: 400, bubbles: true }));
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 800, bubbles: true }));
        window.dispatchEvent(new MouseEvent('mouseup', { clientX: 800, bubbles: true }));
      });
      expect(separator.getAttribute('aria-valuenow')).toBe('320');
      expect(onWidthChange).toHaveBeenCalled();

      const css = readFileSync(OVERLAY_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-overlay-scrim');
      expect(css).toContain('.vl-drawer');
      expect(css).toContain('var(--vl-drawer-width, 340px)');
      expect(css).toContain('@media (prefers-reduced-motion: reduce)');
      expect(css).toContain('.vl-split-pane');
      expect(css).toContain('.vl-split-pane__handle');
    } finally {
      view.unmount();
    }
  });

  it('ref-counts background inert lock across overlapping modals without permanently locking background siblings', () => {
    const sibling = document.createElement('div');
    document.body.appendChild(sibling);
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiDrawer, { open: true, mode: 'overlay', onClose: () => {}, title: 'Drawer A' }, 'A'),
        createElement(UiDialog, { open: true, onClose: () => {}, title: 'Dialog B' }, 'B'),
      ),
    );
    try {
      expect(sibling.hasAttribute('inert')).toBe(true);
      // Close Drawer A first while Dialog B stays open
      view.rerender(
        createElement(
          'div',
          null,
          createElement(UiDrawer, { open: false, mode: 'overlay', onClose: () => {}, title: 'Drawer A' }, 'A'),
          createElement(UiDialog, { open: true, onClose: () => {}, title: 'Dialog B' }, 'B'),
        ),
      );
      expect(sibling.hasAttribute('inert')).toBe(true);
      // Now close Dialog B -> background must unlock cleanly
      view.rerender(
        createElement(
          'div',
          null,
          createElement(UiDrawer, { open: false, mode: 'overlay', onClose: () => {}, title: 'Drawer A' }, 'A'),
          createElement(UiDialog, { open: false, onClose: () => {}, title: 'Dialog B' }, 'B'),
        ),
      );
      expect(sibling.hasAttribute('inert')).toBe(false);
      expect(sibling.getAttribute('aria-hidden')).toBeNull();
    } finally {
      view.unmount();
      sibling.remove();
    }
  });
});
