import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { App } from '../../src/app/App';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STYLES_PATH = resolve('src/app/styles.css');

function injectStylesheet(css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  return style;
}

function readToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function remToPx(remValue: string, rootPx = 16): number {
  const match = remValue.trim().match(/^([0-9]*\.?[0-9]+)rem$/);
  if (!match?.[1]) {
    throw new Error(`Expected rem value, received "${remValue}"`);
  }
  return Number.parseFloat(match[1]) * rootPx;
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

describe('UI-01.02 typography, rhythm and global reset', () => {
  const originalInnerWidth = window.innerWidth;

  afterEach(() => {
    document.head.replaceChildren();
    document.body.replaceChildren();
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: originalInnerWidth,
    });
  });

  it('defines local system font stack, 36/26/18/15/14/12px type hierarchy, 1.5–1.7 line-height, 4–64px spacing, and 10–24px radii with zero remote fonts', () => {
    const css = readFileSync(STYLES_PATH, 'utf8');
    expect(css).not.toMatch(/@font-face[\s\S]*?https?:\/\//i);
    expect(css).not.toMatch(/@import\s+(?:url\()?['"]?https?:\/\//i);

    injectStylesheet(css);

    expect(readToken('--font-sans')).toMatch(/^system-ui\b/i);
    expect(readToken('--font-sans')).toMatch(/\bsans-serif\b/i);
    expect(readToken('--font-mono')).toMatch(/^ui-monospace\b/i);
    expect(readToken('--font-mono')).toMatch(/\bmonospace\b/i);

    // 36 / 26 / 18 / 15 / 14 / 12px hierarchy (plus 16px chat option) in scalable rem
    expect(remToPx(readToken('--font-size-welcome'))).toBe(36);
    expect(remToPx(readToken('--font-size-page'))).toBe(26);
    expect(remToPx(readToken('--font-size-section'))).toBe(18);
    expect(remToPx(readToken('--font-size-chat'))).toBe(16);
    expect(remToPx(readToken('--font-size-card'))).toBe(15);
    expect(remToPx(readToken('--font-size-body'))).toBe(15);
    expect(remToPx(readToken('--font-size-button'))).toBe(14);
    expect(remToPx(readToken('--font-size-nav'))).toBe(14);
    expect(remToPx(readToken('--font-size-meta'))).toBe(12);

    // Line-heights within 1.5–1.7
    for (const token of ['--line-height-heading', '--line-height-body', '--line-height-relaxed']) {
      const value = Number.parseFloat(readToken(token));
      expect(value).toBeGreaterThanOrEqual(1.5);
      expect(value).toBeLessThanOrEqual(1.7);
    }

    // Spacing scale: 4 / 8 / 12 / 16 / 24 / 32 / 48 / 64px
    expect(readToken('--space-1')).toBe('4px');
    expect(readToken('--space-2')).toBe('8px');
    expect(readToken('--space-3')).toBe('12px');
    expect(readToken('--space-4')).toBe('16px');
    expect(readToken('--space-6')).toBe('24px');
    expect(readToken('--space-8')).toBe('32px');
    expect(readToken('--space-12')).toBe('48px');
    expect(readToken('--space-16')).toBe('64px');

    // Radii: 10 / 16 / 20 / 24px
    expect(readToken('--radius-control')).toBe('10px');
    expect(readToken('--radius-card')).toBe('16px');
    expect(readToken('--radius-dialog')).toBe('20px');
    expect(readToken('--radius-composer')).toBe('24px');

    // Tabular numerals enabled for numeric surfaces
    expect(css).toContain('tabular-nums');
  });

  it('replaces unscoped global main/section/nav/button width rules with scoped styles and avoids document overflow at 360px and 1440px', async () => {
    const css = readFileSync(STYLES_PATH, 'utf8');
    const styleEl = injectStylesheet(css);
    const sheet = styleEl.sheet;
    expect(sheet).not.toBeNull();
    const allRules = collectStyleRules(sheet!.cssRules);

    // Generic global layout/width rules on bare main/header/section/nav and bare button width:100% must be removed
    const bareLayoutSelectors = allRules
      .map(r => r.selectorText.trim())
      .filter(sel => /^(main|header|section|nav)$/.test(sel));
    expect(bareLayoutSelectors).toEqual([]);

    const bareButtonFullWidth = allRules.filter(
      r => r.selectorText.trim() === 'button' && r.style.getPropertyValue('width') === '100%',
    );
    expect(bareButtonFullWidth).toEqual([]);

    // Scoped workspace/foundational selectors exist
    const selectors = allRules.map(r => r.selectorText);
    expect(selectors.some(s => s.includes('#workspace-main'))).toBe(true);
    expect(selectors.some(s => s.includes('.vl-section'))).toBe(true);
    expect(selectors.some(s => s.includes('.vl-nav'))).toBe(true);

    // Mount App at 360px and 1440px and assert zero document horizontal overflow or fixed widths > viewport
    const host = document.createElement('div');
    host.id = 'root';
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(App));
      });

      for (const viewportWidth of [360, 1440] as const) {
        Object.defineProperty(window, 'innerWidth', {
          configurable: true,
          writable: true,
          value: viewportWidth,
        });

        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
        const main = host.querySelector('#workspace-main') as HTMLElement;
        expect(main).not.toBeNull();
        const mainStyle = getComputedStyle(main);
        expect(mainStyle.boxSizing).toBe('border-box');
        expect(mainStyle.overflowWrap).toBe('anywhere');

        for (const el of Array.from(host.querySelectorAll<HTMLElement>('*'))) {
          const computed = getComputedStyle(el);
          const minWidthPx = computed.minWidth.endsWith('px')
            ? Number.parseFloat(computed.minWidth)
            : 0;
          expect(minWidthPx).toBeLessThanOrEqual(viewportWidth);
        }
      }
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('keeps headings legible and unclipped at 200% zoom', () => {
    const css = readFileSync(STYLES_PATH, 'utf8');
    const styleEl = injectStylesheet(css);
    const allRules = collectStyleRules(styleEl.sheet!.cssRules);

    // html must preserve relative 100% base font sizing so 200% zoom/text-scale scales rem tokens
    const htmlRule = allRules.find(r => r.selectorText.trim() === 'html');
    expect(htmlRule?.style.getPropertyValue('font-size')).toBe('100%');

    // At 200% scale (root = 32px), rem hierarchy scales cleanly in strict descending order
    const welcome200 = remToPx(readToken('--font-size-welcome'), 32);
    const page200 = remToPx(readToken('--font-size-page'), 32);
    const section200 = remToPx(readToken('--font-size-section'), 32);
    const card200 = remToPx(readToken('--font-size-card'), 32);

    expect(welcome200).toBe(72);
    expect(page200).toBe(52);
    expect(section200).toBe(36);
    expect(card200).toBe(30);
    expect(welcome200).toBeGreaterThan(page200);
    expect(page200).toBeGreaterThan(section200);
    expect(section200).toBeGreaterThan(card200);

    // Heading rules wrap long text and never clip or truncate at 200% zoom
    const headingRules = allRules.filter(r =>
      /\b(h1|h2|h3|\.vl-heading-welcome|\.vl-heading-page|\.vl-heading-section|\.vl-heading-card)\b/.test(
        r.selectorText,
      ),
    );
    expect(headingRules.length).toBeGreaterThan(0);
    for (const rule of headingRules) {
      expect(rule.style.getPropertyValue('overflow')).not.toBe('hidden');
      expect(rule.style.getPropertyValue('white-space')).not.toBe('nowrap');
      expect(rule.style.getPropertyValue('text-overflow')).not.toBe('ellipsis');
      expect(rule.style.getPropertyValue('max-height')).toBe('');
    }
  });

  it('maintains functional keyboard skip link and visible focus outline', async () => {
    const css = readFileSync(STYLES_PATH, 'utf8');
    const styleEl = injectStylesheet(css);
    const allRules = collectStyleRules(styleEl.sheet!.cssRules);

    const host = document.createElement('div');
    host.id = 'root';
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(App));
      });

      const skipLink = host.querySelector<HTMLAnchorElement>('a.skip-link');
      const main = host.querySelector<HTMLElement>('#workspace-main');
      expect(skipLink).not.toBeNull();
      expect(main).not.toBeNull();
      expect(skipLink!.getAttribute('href')).toBe('#workspace-main');
      expect(main!.tabIndex).toBe(-1);

      // Offscreen before focus, and focusable via keyboard Tab
      expect(skipLink!.matches(':focus')).toBe(false);
      expect(getComputedStyle(skipLink!).left).toBe('-9999px');

      act(() => {
        skipLink!.focus();
      });
      expect(document.activeElement).toBe(skipLink);
      expect(skipLink!.matches(':focus')).toBe(true);

      // CSS focus / focus-visible rules reposition skip link onscreen and preserve 2px/3px focus ring
      const skipFocusRules = allRules.filter(
        r => r.selectorText.trim() === '.skip-link:focus' || r.selectorText.trim() === '.skip-link:focus-visible',
      );
      expect(skipFocusRules.length).toBe(2);
      for (const rule of skipFocusRules) {
        expect(rule.style.getPropertyValue('position')).toBe('fixed');
        expect(rule.style.getPropertyValue('left')).toBe('16px');
        expect(rule.style.getPropertyValue('top')).toBe('16px');
      }

      // Skip target (#workspace-main) accepts focus directly
      act(() => {
        main!.focus();
      });
      expect(document.activeElement).toBe(main);

      // Focus ring tokens and :focus-visible rule remain 2px solid outline with 3px offset
      expect(readToken('--focus-ring-width')).toBe('2px');
      expect(readToken('--focus-ring-offset')).toBe('3px');
      const focusVisibleRule = allRules.find(r => r.selectorText.trim() === ':focus-visible');
      expect(focusVisibleRule?.style.getPropertyValue('outline')).toContain('var(--focus-ring-width)');
      expect(focusVisibleRule?.style.getPropertyValue('outline')).toContain('var(--color-focus)');
      expect(focusVisibleRule?.style.getPropertyValue('outline-offset')).toBe('var(--focus-ring-offset)');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
