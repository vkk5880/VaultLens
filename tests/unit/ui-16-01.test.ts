// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceFrame } from '../../src/components/WorkspaceFrame';
import { UiButton } from '../../src/components/UiButton';
import { UiTabs } from '../../src/components/UiStatus';
import { UiDialog } from '../../src/components/UiOverlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STYLES_PATH = resolve('src/app/styles.css');
const CONTROLS_CSS_PATH = resolve('src/components/ui-controls.css');
const OVERLAY_CSS_PATH = resolve('src/components/ui-overlay.css');
const COMPONENTS_DIR = resolve('src/components');

function luminance(hex: string): number {
  const c = hex.trim().toUpperCase();
  const ch = (idx: number) => {
    const v = Number.parseInt(c.slice(idx, idx + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * ch(1) + 0.7152 * ch(3) + 0.0722 * ch(5);
}

function contrast(a: string, b: string): number {
  const l1 = luminance(a);
  const l2 = luminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function readToken(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim().toUpperCase();
}

describe('UI-16.01 keyboard, forced-colors and reduced-motion audit', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
    document.documentElement.removeAttribute('data-theme');
  });

  it('enforces 2px/3px :focus-visible outlines across primitives and overlays with zero hover-only hidden action selectors', () => {
    const stylesCss = readFileSync(STYLES_PATH, 'utf8');
    const controlsCss = readFileSync(CONTROLS_CSS_PATH, 'utf8');
    const overlayCss = readFileSync(OVERLAY_CSS_PATH, 'utf8');

    expect(stylesCss).toContain(':focus-visible');
    expect(stylesCss).toContain('var(--focus-ring-width)');
    expect(stylesCss).toContain('var(--focus-ring-offset)');

    // Primitive focus-visible coverage
    for (const selector of [
      '.vl-btn:focus-visible',
      '.vl-field__control:focus-visible',
      '.vl-switch__input:focus-visible + .vl-switch__track',
      '.vl-tab:focus-visible',
      '.vl-chip:focus-visible',
      '.vl-menu__item:focus-visible',
    ]) {
      expect(controlsCss).toContain(selector);
    }

    for (const selector of [
      '.vl-split-pane__handle:focus-visible',
      '.vl-consent-details__summary:focus-visible',
      '.vl-overlay-dialog:focus-visible',
      '.vl-drawer:focus-visible',
    ]) {
      expect(overlayCss).toContain(selector);
    }

    // Zero hover-only hidden visibility / opacity reveal rules lacking focus parity
    const cssFiles = readdirSync(COMPONENTS_DIR).filter(f => f.endsWith('.css'));
    for (const file of cssFiles) {
      const css = readFileSync(resolve(COMPONENTS_DIR, file), 'utf8');
      const ruleMatches = css.matchAll(/([^{}]+)\{([^{}]+)\}/g);
      for (const match of ruleMatches) {
        const selector = match[1] ?? '';
        const body = match[2] ?? '';
        if (
          selector.includes(':hover') &&
          (/visibility\s*:\s*visible/.test(body) || /opacity\s*:\s*1\b/.test(body))
        ) {
          expect(selector).toMatch(/:focus-within|:focus-visible/);
        }
      }
    }
  });

  it('provides @media (forced-colors: active) borders/outlines and disables animations under @media (prefers-reduced-motion: reduce)', () => {
    const stylesCss = readFileSync(STYLES_PATH, 'utf8');
    const controlsCss = readFileSync(CONTROLS_CSS_PATH, 'utf8');
    const overlayCss = readFileSync(OVERLAY_CSS_PATH, 'utf8');

    for (const css of [stylesCss, controlsCss, overlayCss]) {
      expect(css).toContain('@media (forced-colors: active)');
      expect(css).toMatch(/ButtonBorder|CanvasText|Highlight/);
      expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    }

    expect(controlsCss).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*\.vl-spinner[\s\S]*animation:\s*none/);
    expect(controlsCss).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*\.vl-btn[\s\S]*transition:\s*none/);
    expect(overlayCss).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*\.vl-overlay-dialog[\s\S]*animation:\s*none/);

    // Every CSS file defining @keyframes must include @media (prefers-reduced-motion: reduce)
    const cssFiles = readdirSync(COMPONENTS_DIR).filter(f => f.endsWith('.css'));
    for (const file of cssFiles) {
      const css = readFileSync(resolve(COMPONENTS_DIR, file), 'utf8');
      if (css.includes('@keyframes')) {
        expect(css).toContain('@media (prefers-reduced-motion: reduce)');
      }
    }
  });

  it('meets Light/Dark WCAG 2.2 AA contrast and preserves logical keyboard tab order and dialog focus trapping', () => {
    const stylesCss = readFileSync(STYLES_PATH, 'utf8');
    const styleEl = document.createElement('style');
    styleEl.textContent = stylesCss;
    document.head.appendChild(styleEl);

    for (const theme of ['light', 'dark'] as const) {
      document.documentElement.dataset.theme = theme;
      const bg = readToken('--color-surface');
      const canvas = readToken('--color-canvas');
      const selected = readToken('--color-selected');
      const text = readToken('--color-text');
      const muted = readToken('--color-muted');
      const onSelectedMuted = readToken('--color-on-selected-muted');
      const focus = readToken('--color-focus');
      const borderStrong = readToken('--color-border-strong');

      expect(contrast(text, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(text, canvas)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(muted, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(onSelectedMuted, selected)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(focus, bg)).toBeGreaterThanOrEqual(3);
      expect(contrast(focus, selected)).toBeGreaterThanOrEqual(3);
      expect(contrast(borderStrong, bg)).toBeGreaterThanOrEqual(3);
    }

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const onSelectSection = vi.fn();
    const onSelectTab = vi.fn();
    const onClose = vi.fn();

    act(() => {
      root.render(
        createElement(
          WorkspaceFrame,
          { activeSection: 'chats', onSelectSection },
          createElement(
            'div',
            null,
            createElement(UiTabs, {
              label: 'Mode',
              activeId: 'a',
              onSelect: onSelectTab,
              tabs: [
                { id: 'a', label: 'Alpha' },
                { id: 'b', label: 'Beta' },
              ],
            }),
            createElement(UiButton, { variant: 'primary' }, 'Open review'),
            createElement(
              UiDialog,
              { open: true, onClose, title: 'Confirm action' },
              createElement(UiButton, { variant: 'outline' }, 'Inside dialog'),
            ),
          ),
        ),
      );
    });

    try {
      // Tabbing inside modal dialog wraps cleanly between close button and dialog action
      const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
      const dialogButtons = Array.from(dialog.querySelectorAll<HTMLButtonElement>('button'));
      expect(dialogButtons.length).toBeGreaterThanOrEqual(2);
      const first = dialogButtons[0]!;
      const last = dialogButtons[dialogButtons.length - 1]!;
      act(() => {
        last.focus();
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
      });
      expect(document.activeElement).toBe(first);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
