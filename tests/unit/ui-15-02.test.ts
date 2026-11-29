// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const OVERLAY_CSS_PATH = resolve('src/components/ui-overlay.css');
const KNOWLEDGE_CSS_PATH = resolve('src/components/knowledge.css');
const EDITOR_CSS_PATH = resolve('src/components/editor.css');
const ANALYTICS_CSS_PATH = resolve('src/components/analytics.css');

function injectStylesheet(css: string): HTMLStyleElement {
  const style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);
  return style;
}

function parsePx(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed === '0' || trimmed === 'auto' || trimmed === 'none') return 0;
  const pxMatch = trimmed.match(/^([0-9]*\.?[0-9]+)px$/);
  if (pxMatch?.[1]) return Number.parseFloat(pxMatch[1]);
  const remMatch = trimmed.match(/^([0-9]*\.?[0-9]+)rem$/);
  if (remMatch?.[1]) return Number.parseFloat(remMatch[1]) * 16;
  return null;
}

function collectNonDesktopStyleRules(ruleList: CSSRuleList): CSSStyleRule[] {
  const rules: CSSStyleRule[] = [];
  for (const rule of Array.from(ruleList)) {
    if ('selectorText' in rule && 'style' in rule) {
      rules.push(rule as CSSStyleRule);
    } else if ('cssRules' in rule && 'media' in rule && (rule as CSSMediaRule).media) {
      const media = rule as CSSMediaRule;
      if (!media.media.mediaText.includes('min-width')) {
        rules.push(...collectNonDesktopStyleRules(media.cssRules));
      }
    }
  }
  return rules;
}

describe('UI-15.02 adaptive detail, tables and editors', () => {
  afterEach(() => {
    document.head.replaceChildren();
  });

  it('switches dialogs/drawers to full-screen 100dvw x 100dvh sheets with sticky header, safe-area footer, and 44px close button below 768px', () => {
    const overlayCss = readFileSync(OVERLAY_CSS_PATH, 'utf8');
    expect(overlayCss).toContain('@media (max-width: 767px)');
    expect(overlayCss).toContain('100dvw');
    expect(overlayCss).toContain('100dvh');
    expect(overlayCss).toContain('border-radius: 0');
    expect(overlayCss).toContain('.vl-overlay-header');
    expect(overlayCss).toContain('.vl-overlay-footer');
    expect(overlayCss).toContain('position: sticky');
    expect(overlayCss).toContain('env(safe-area-inset-bottom');
    expect(overlayCss).toMatch(/max-width:\s*767px[\s\S]*\.vl-overlay-header[\s\S]*--touch-target-min/);
    expect(overlayCss).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(overlayCss).toContain('@media (min-width: 768px)');
  });

  it('stacks knowledge capture/filter panes below 768px, collapses Markdown split editor below 1024px, and enforces 44px touch targets', () => {
    const knowledgeCss = readFileSync(KNOWLEDGE_CSS_PATH, 'utf8');
    const editorCss = readFileSync(EDITOR_CSS_PATH, 'utf8');

    expect(knowledgeCss).toContain('@media (max-width: 767px)');
    expect(knowledgeCss).toContain('.vl-knowledge-browser__filters');
    expect(knowledgeCss).toContain('.vl-capture-grid');
    expect(knowledgeCss).toContain('min-height: var(--touch-target-min)');
    expect(knowledgeCss).toContain('overflow-x: auto');

    expect(editorCss).toContain('@media (max-width: 1023px)');
    expect(editorCss).toContain('.vl-md-editor__panes--split');
    expect(editorCss).toContain('.vl-md-editor__preview-pane');
    expect(editorCss).toContain('overflow-x: auto');
    expect(editorCss).toContain('min-height: var(--touch-target-min)');
  });

  it('enforces contained 2-axis scrolling on analytics tables/charts and ensures zero non-scrollable rule forces min-width > 320px', () => {
    const analyticsCss = readFileSync(ANALYTICS_CSS_PATH, 'utf8');
    expect(analyticsCss).toContain('.vl-analytics-table-wrap');
    expect(analyticsCss).toContain('overflow-x: auto');
    expect(analyticsCss).toContain('max-width: 100%');
    expect(analyticsCss).toContain('.vl-analytics-chart-figure');

    for (const path of [OVERLAY_CSS_PATH, KNOWLEDGE_CSS_PATH, EDITOR_CSS_PATH, ANALYTICS_CSS_PATH]) {
      const css = readFileSync(path, 'utf8');
      const styleEl = injectStylesheet(css);
      const nonDesktopRules = collectNonDesktopStyleRules(styleEl.sheet!.cssRules);

      for (const rule of nonDesktopRules) {
        const overflowX = rule.style.getPropertyValue('overflow-x');
        const overflow = rule.style.getPropertyValue('overflow');
        const isScrollable = overflowX === 'auto' || overflowX === 'scroll' || overflow === 'auto' || overflow === 'scroll';
        if (isScrollable) continue;

        const minWidthPx = parsePx(rule.style.getPropertyValue('min-width'));
        if (minWidthPx !== null) {
          expect(minWidthPx).toBeLessThanOrEqual(320);
        }
      }
    }
  });
});
