// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UiButton, UiIcon, UI_ICON_NAMES } from '../../src/components/UiButton';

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

function collectStyleRules(ruleList: CSSRuleList): CSSStyleRule[] {
  const result: CSSStyleRule[] = [];
  for (const rule of Array.from(ruleList)) {
    if ('selectorText' in rule && 'style' in rule) {
      result.push(rule as CSSStyleRule);
    } else if ('cssRules' in rule) {
      result.push(...collectStyleRules((rule as CSSMediaRule).cssRules));
    }
  }
  return result;
}

function collectMediaRules(ruleList: CSSRuleList): CSSMediaRule[] {
  const result: CSSMediaRule[] = [];
  for (const rule of Array.from(ruleList)) {
    if ('conditionText' in rule || ('media' in rule && 'cssRules' in rule)) {
      result.push(rule as CSSMediaRule);
    }
  }
  return result;
}

describe('UI-02.01 buttons and icon system', () => {
  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('renders all six button variants with distinct semantic classes, type="button" default, and optional type="submit" / block layout', () => {
    const onClick = vi.fn();
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiButton, { variant: 'primary', onClick }, 'Primary'),
        createElement(UiButton, { variant: 'secondary', onClick }, 'Secondary'),
        createElement(UiButton, { variant: 'outline', onClick }, 'Outline'),
        createElement(UiButton, { variant: 'ghost', onClick }, 'Ghost'),
        createElement(UiButton, { variant: 'destructive', onClick }, 'Delete'),
        createElement(UiButton, { variant: 'icon', 'aria-label': 'Close panel', icon: 'close', onClick }),
        createElement(UiButton, { variant: 'primary', type: 'submit', block: true }, 'Submit form'),
      ),
    );

    try {
      const buttons = Array.from(view.host.querySelectorAll('button'));
      expect(buttons).toHaveLength(7);

      expect(buttons[0]?.className).toContain('vl-btn--primary');
      expect(buttons[1]?.className).toContain('vl-btn--secondary');
      expect(buttons[2]?.className).toContain('vl-btn--outline');
      expect(buttons[3]?.className).toContain('vl-btn--ghost');
      expect(buttons[4]?.className).toContain('vl-btn--destructive');
      expect(buttons[5]?.className).toContain('vl-btn--icon');

      for (let i = 0; i < 6; i++) {
        expect(buttons[i]?.getAttribute('type')).toBe('button');
      }
      expect(buttons[6]?.getAttribute('type')).toBe('submit');
      expect(buttons[6]?.className).toContain('vl-button-block');

      act(() => {
        buttons[0]?.click();
      });
      expect(onClick).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('suppresses onClick on disabled and busy buttons while keeping label text stable and rendering an inline spinner', () => {
    const onClick = vi.fn();
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(UiButton, { variant: 'primary', disabled: true, onClick }, 'Save changes'),
        createElement(UiButton, { variant: 'primary', busy: true, onClick }, 'Saving changes'),
        createElement(
          UiButton,
          { variant: 'icon', 'aria-label': 'Refresh data', icon: 'refresh', busy: true, onClick },
        ),
      ),
    );

    try {
      const buttons = Array.from(view.host.querySelectorAll('button'));
      const disabledBtn = buttons[0]!;
      const busyBtn = buttons[1]!;
      const busyIconBtn = buttons[2]!;

      expect(disabledBtn.disabled).toBe(true);
      expect(busyBtn.getAttribute('aria-busy')).toBe('true');
      expect(busyBtn.textContent).toContain('Saving changes');
      expect(busyBtn.querySelector('.vl-spinner')).not.toBeNull();

      expect(busyIconBtn.getAttribute('aria-busy')).toBe('true');
      expect(busyIconBtn.querySelector('.vl-spinner')).not.toBeNull();

      act(() => {
        disabledBtn.click();
        busyBtn.click();
        busyIconBtn.click();
      });
      expect(onClick).not.toHaveBeenCalled();

      act(() => {
        busyBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        busyBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
      });
      expect(onClick).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });

  it('exposes aria-label and focusable/hoverable tooltip on icon buttons', () => {
    const view = renderIntoBody(
      createElement(UiButton, {
        variant: 'icon',
        'aria-label': 'Inspect privacy state',
        icon: 'shield',
        tooltip: 'Inspect privacy state',
      }),
    );

    try {
      const button = view.host.querySelector('button');
      const tooltip = view.host.querySelector('[role="tooltip"]');
      expect(button).not.toBeNull();
      expect(tooltip).not.toBeNull();
      expect(button?.getAttribute('aria-label')).toBe('Inspect privacy state');
      expect(tooltip?.textContent).toBe('Inspect privacy state');
      expect(tooltip?.getAttribute('data-visible')).toBe('false');

      act(() => {
        button?.focus();
      });
      expect(document.activeElement).toBe(button);
      expect(tooltip?.getAttribute('data-visible')).toBe('true');

      act(() => {
        button?.blur();
      });
      expect(tooltip?.getAttribute('data-visible')).toBe('false');
    } finally {
      view.unmount();
    }
  });

  it('renders the full curated local inline SVG icon set with stroke=currentColor and aria-hidden by default', () => {
    const requiredIcons = [
      'shield',
      'lock',
      'unlock',
      'cloud',
      'chat',
      'search',
      'document',
      'table',
      'chart',
      'note',
      'plus',
      'close',
      'chevron',
      'check',
      'warning',
      'trash',
      'copy',
      'expand',
      'refresh',
      'mic',
      'stop',
    ] as const;

    for (const name of requiredIcons) {
      expect(UI_ICON_NAMES).toContain(name);
    }

    const view = renderIntoBody(
      createElement(
        'div',
        null,
        ...requiredIcons.map(name => createElement(UiIcon, { key: name, name })),
      ),
    );

    try {
      const svgs = Array.from(view.host.querySelectorAll('svg'));
      expect(svgs).toHaveLength(requiredIcons.length);
      for (const svg of svgs) {
        expect(svg.getAttribute('aria-hidden')).toBe('true');
        expect(svg.getAttribute('stroke')).toBe('currentColor');
        expect(svg.getAttribute('stroke-width')).toBe('1.75');
        expect(svg.getAttribute('fill')).toBe('none');
      }
    } finally {
      view.unmount();
    }
  });

  it('defines tactile button, icon, spinner, tooltip, and >=44px coarse/mobile touch rules in ui-controls.css', () => {
    const css = readFileSync(CONTROLS_CSS_PATH, 'utf8');
    expect(css).not.toMatch(/https?:\/\//i);

    const styleEl = document.createElement('style');
    styleEl.textContent = css;
    document.head.appendChild(styleEl);

    const allRules = collectStyleRules(styleEl.sheet!.cssRules);
    const mediaRules = collectMediaRules(styleEl.sheet!.cssRules);

    expect(allRules.some(r => r.selectorText.includes('.vl-btn'))).toBe(true);
    expect(allRules.some(r => r.selectorText.includes('.vl-btn--primary'))).toBe(true);
    expect(allRules.some(r => r.selectorText.includes('.vl-btn--icon'))).toBe(true);
    expect(allRules.some(r => r.selectorText.includes('.vl-tooltip'))).toBe(true);

    const coarseMedia = mediaRules.find(
      m => m.media.mediaText.includes('max-width: 767px') && m.media.mediaText.includes('pointer: coarse'),
    );
    expect(coarseMedia).toBeDefined();
    const coarseRules = collectStyleRules(coarseMedia!.cssRules);
    const coarseIconRule = coarseRules.find(r => r.selectorText.includes('.vl-btn--icon'));
    expect(coarseIconRule?.style.getPropertyValue('min-width')).toBe('var(--touch-target-min)');
    expect(coarseIconRule?.style.getPropertyValue('min-height')).toBe('var(--touch-target-min)');
  });
});
