// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  UiChip,
  UiStatusPill,
  UiSwitch,
  UiTabs,
} from '../../src/components/UiStatus';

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

describe('UI-02.03 toggle, tabs and status primitives', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('UiSwitch reflects controlled checked state without optimistic mutation when pending or disabled', () => {
    const onCheckedChange = vi.fn();
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiSwitch, {
          label: 'Device Only mode',
          description: 'Blocks all outbound cloud inference.',
          checked: true,
          onCheckedChange,
        }),
        createElement(UiSwitch, {
          label: 'Encrypted cloud sync',
          description: 'Verifying policy state…',
          checked: false,
          pending: true,
          pendingLabel: 'Applying…',
          onCheckedChange,
        }),
        createElement(UiSwitch, {
          label: 'Cloud fallback',
          checked: false,
          disabled: true,
          disabledReason: 'Blocked while Device Only verification is pending.',
          onCheckedChange,
        }),
      ),
    );

    try {
      const switches = Array.from(view.host.querySelectorAll<HTMLInputElement>('input[role="switch"]'));
      expect(switches).toHaveLength(3);

      const readySwitch = switches[0]!;
      const pendingSwitch = switches[1]!;
      const disabledSwitch = switches[2]!;

      expect(readySwitch.checked).toBe(true);
      expect(pendingSwitch.checked).toBe(false);
      expect(pendingSwitch.disabled).toBe(true);
      expect(pendingSwitch.getAttribute('aria-busy')).toBe('true');
      expect(view.host.querySelectorAll('.vl-spinner')).toHaveLength(1);

      expect(disabledSwitch.disabled).toBe(true);
      const disabledDescId = disabledSwitch.getAttribute('aria-describedby')!;
      expect(document.getElementById(disabledDescId)?.textContent).toContain(
        'Blocked while Device Only verification is pending.',
      );

      act(() => {
        pendingSwitch.click();
        disabledSwitch.click();
      });
      expect(onCheckedChange).not.toHaveBeenCalled();
      expect(pendingSwitch.checked).toBe(false);

      act(() => {
        readySwitch.click();
      });
      expect(onCheckedChange).toHaveBeenCalledWith(false);
      // Still controlled by caller prop until parent commits
      expect(readySwitch.checked).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it('UiTabs supports ArrowLeft/ArrowRight/Home/End navigation and aria-selected in segmented and underline variants', () => {
    function TabsHarness({ variant }: { variant: 'segmented' | 'underline' }) {
      const [activeId, setActiveId] = useState('chart');
      return createElement(UiTabs, {
        label: 'Artifact view',
        variant,
        activeId,
        onSelect: setActiveId,
        tabs: [
          { id: 'chart', label: 'Chart' },
          { id: 'table', label: 'Table' },
          { id: 'sheet', label: 'Sheet', disabled: true },
          { id: 'source', label: 'Source' },
        ],
      });
    }

    for (const variant of ['segmented', 'underline'] as const) {
      const view = renderIntoBody(createElement(TabsHarness, { variant }));
      try {
        const tablist = view.host.querySelector('[role="tablist"]')!;
        expect(tablist.className).toContain(`vl-tabs--${variant}`);

        const tabs = Array.from(view.host.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
        expect(tabs).toHaveLength(4);
        expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');
        expect(tabs[0]?.tabIndex).toBe(0);
        expect(tabs[1]?.tabIndex).toBe(-1);

        act(() => {
          tabs[0]?.focus();
          tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabs[1]);
        expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');

        // ArrowRight skips disabled tab[2] and lands on tab[3]
        act(() => {
          tabs[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabs[3]);
        expect(tabs[3]?.getAttribute('aria-selected')).toBe('true');

        // Home moves to first enabled tab[0]
        act(() => {
          tabs[3]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabs[0]);
        expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');

        // End moves to last enabled tab[3]
        act(() => {
          tabs[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabs[3]);

        // ArrowLeft moves back to tab[1] skipping disabled tab[2]
        act(() => {
          tabs[3]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        });
        expect(document.activeElement).toBe(tabs[1]);
      } finally {
        view.unmount();
      }
    }
  });

  it('UiStatusPill pairs icon + label across tones and never styles pending states as privacy green', () => {
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiStatusPill, { tone: 'privacy', label: 'Device Only active' }),
        createElement(UiStatusPill, { tone: 'privacy', pending: true, label: 'Verifying privacy…' }),
        createElement(UiStatusPill, { tone: 'cloud', label: 'Online session permitted' }),
        createElement(UiStatusPill, { tone: 'vault', label: 'Vault unlocked' }),
        createElement(UiStatusPill, { tone: 'danger', label: 'Policy denied' }),
        createElement(UiStatusPill, { tone: 'neutral', label: 'Vault locked' }),
      ),
    );

    try {
      const pills = Array.from(view.host.querySelectorAll('.vl-pill'));
      expect(pills).toHaveLength(6);

      expect(pills[0]?.className).toContain('vl-pill--privacy');
      expect(pills[0]?.querySelector('svg')).not.toBeNull();

      // Pending must never receive privacy green class even if tone="privacy" was passed
      expect(pills[1]?.className).not.toContain('vl-pill--privacy');
      expect(pills[1]?.className).toContain('vl-pill--warning');
      expect(pills[1]?.textContent).toContain('Verifying privacy…');
      expect(pills[1]?.querySelector('svg')).not.toBeNull();

      for (const pill of pills) {
        expect(pill.querySelector('svg')).not.toBeNull();
        expect(pill.textContent?.trim().length).toBeGreaterThan(0);
      }

      const css = readFileSync(CONTROLS_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-pill--privacy');
      expect(css).toContain('--color-privacy-surface');
      expect(css).toContain('.vl-tabs--underline');
      expect(css).toContain('.vl-switch');
    } finally {
      view.unmount();
    }
  });

  it('UiChip renders citation index, title, locator, and optional removable action without nested buttons', () => {
    const onSelect = vi.fn();
    const onRemove = vi.fn();
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiChip, {
          index: 1,
          label: 'Q3 Spend Report',
          locator: 'p.4',
          onClick: onSelect,
        }),
        createElement(UiChip, {
          label: 'budget.csv',
          icon: 'table',
          onRemove,
          removeLabel: 'Remove budget.csv',
        }),
      ),
    );

    try {
      const citationBtn = view.host.querySelector('button.vl-chip') as HTMLButtonElement;
      expect(citationBtn).not.toBeNull();
      expect(citationBtn.textContent).toContain('[1]');
      expect(citationBtn.textContent).toContain('Q3 Spend Report');
      expect(citationBtn.textContent).toContain('p.4');
      act(() => {
        citationBtn.click();
      });
      expect(onSelect).toHaveBeenCalledTimes(1);

      const removeBtn = view.host.querySelector('button[aria-label="Remove budget.csv"]') as HTMLButtonElement;
      expect(removeBtn).not.toBeNull();
      // Ensure no nested buttons exist inside DOM
      expect(removeBtn.closest('button')).toBe(removeBtn);
      expect(removeBtn.parentElement?.tagName.toLowerCase()).not.toBe('button');
      act(() => {
        removeBtn.click();
      });
      expect(onRemove).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });
});
