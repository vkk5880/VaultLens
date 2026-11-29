// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { SafeMarkdown } from '../../src/components/SafeMarkdown';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STREAMDOWN_CSS_PATH = resolve('src/components/streamdown.css');

describe('UI-05.04 markdown visual language', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('renders headings (h3-h6), lists, inline/fenced code, and tables with scope=col inside .vl-markdown', async () => {
    const sample = [
      '# Top Heading',
      '## Subheading',
      '### Detail Heading',
      '#### Deep Heading',
      '',
      'Paragraph with `inlineCode` and **bold** text.',
      '',
      '- Bullet one',
      '- Bullet two',
      '',
      '~~~ts',
      'const total = 42;',
      '~~~',
      '',
      'Metric | Value',
      '--- | ---',
      'Alpha | 100.00',
    ].join('\n');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(SafeMarkdown, { text: sample }));
      });

      const wrapper = host.querySelector('[aria-label="Markdown preview"]');
      expect(wrapper).not.toBeNull();
      expect(wrapper?.classList.contains('vl-markdown')).toBe(true);

      expect(wrapper?.querySelector('h3')?.textContent).toBe('Top Heading');
      expect(wrapper?.querySelector('h4')?.textContent).toBe('Subheading');
      expect(wrapper?.querySelector('h5')?.textContent).toBe('Detail Heading');
      expect(wrapper?.querySelector('h6')?.textContent).toBe('Deep Heading');
      expect(wrapper?.querySelector('h1, h2')).toBeNull();

      const listItems = wrapper?.querySelectorAll('ul > li');
      expect(listItems?.length).toBe(2);

      const inlineCode = Array.from(wrapper?.querySelectorAll('p code') ?? []).find(
        c => c.textContent === 'inlineCode',
      );
      expect(inlineCode).toBeDefined();

      const pre = wrapper?.querySelector('pre.vl-markdown__pre, pre');
      expect(pre).not.toBeNull();
      expect(pre?.querySelector('code')?.textContent).toBe('const total = 42;');

      const tableWrap = wrapper?.querySelector('.vl-markdown__table-wrap');
      expect(tableWrap).not.toBeNull();
      expect((tableWrap as HTMLElement).style.overflowX).toBe('auto');

      const headers = Array.from(wrapper?.querySelectorAll('th') ?? []);
      expect(headers).toHaveLength(2);
      expect(headers.every(th => th.getAttribute('scope') === 'col')).toBe(true);

      const css = readFileSync(STREAMDOWN_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-markdown');
      expect(css).toContain('var(--color-surface-muted)');
      expect(css).toContain('var(--font-mono)');
      expect(css).toContain('var(--color-primary)');
      expect(css).toContain('blockquote');
      expect(css).toContain('tabular-nums');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('renders hostile script, img onerror, and javascript links as inert literal text with zero active elements', async () => {
    const hostile = [
      '<script>alert(1)</script>',
      '<img src="https://evil.test/x" onerror="alert(1)">',
      '[click me](javascript:alert(1))',
    ].join('\n\n');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(SafeMarkdown, { text: hostile, enhanced: true }));
        await new Promise(resolve => setTimeout(resolve, 30));
      });

      const wrapper = host.querySelector('[aria-label="Markdown preview"]');
      expect(wrapper).not.toBeNull();
      expect(wrapper?.classList.contains('vl-markdown')).toBe(true);
      expect(wrapper?.querySelector('script, a, img, iframe, svg')).toBeNull();
      expect(wrapper?.textContent).toContain('<script>alert(1)</script>');
      expect(wrapper?.textContent).toContain('<img src="https://evil.test/x" onerror="alert(1)">');
      expect(wrapper?.textContent).toContain('[click me](javascript:alert(1))');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
