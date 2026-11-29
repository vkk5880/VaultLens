// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import StreamdownRenderer from '../../src/components/StreamdownRenderer';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const STREAMDOWN_CSS_PATH = resolve('src/components/streamdown.css');

function mockMatchMedia(reducedMotion: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reducedMotion : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe('UI-05.05 streaming renderer and code controls', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it('renders local header and Copy code button with 1.5s Copied feedback on fenced code blocks without active links/images', async () => {
    vi.useFakeTimers();
    mockMatchMedia(false);
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const markdown = [
      '### Overview',
      '',
      '```typescript',
      'const value = 42;',
      '```',
      '',
      '[blocked link](https://example.com)',
      '',
      '![blocked alt](https://example.com/pic.png)',
    ].join('\n');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(StreamdownRenderer, {
            text: markdown,
            streaming: false,
            fallback: createElement('p', null, 'Literal fallback'),
          }),
        );
      });

      expect(host.querySelector('a, img, script, iframe')).toBeNull();
      expect(host.querySelector('[aria-live]')).toBeNull();

      const codeBlock = host.querySelector('.vl-code-block');
      expect(codeBlock).not.toBeNull();
      expect(codeBlock?.querySelector('.vl-code-block__lang')?.textContent).toBe('typescript');
      expect(codeBlock?.querySelector('pre code')?.textContent).toContain('const value = 42;');

      const copyBtn = codeBlock?.querySelector('button[type="button"]') as HTMLButtonElement | null;
      expect(copyBtn).not.toBeNull();
      expect(copyBtn?.textContent).toContain('Copy code');
      copyBtn!.focus();
      expect(document.activeElement).toBe(copyBtn);

      await act(async () => {
        copyBtn!.click();
        await Promise.resolve();
      });

      expect(writeText).toHaveBeenCalledWith('const value = 42;');
      expect(copyBtn?.textContent).toContain('Copied');

      await act(async () => {
        vi.advanceTimersByTime(1500);
      });
      expect(copyBtn?.textContent).toContain('Copy code');

      const css = readFileSync(STREAMDOWN_CSS_PATH, 'utf8');
      expect(css).toContain('.vl-code-block');
      expect(css).toContain('.vl-code-block__header');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('disables streaming animation under prefers-reduced-motion: reduce', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      mockMatchMedia(false);
      await act(async () => {
        root.render(
          createElement(StreamdownRenderer, {
            text: 'Streaming token...',
            streaming: true,
            fallback: createElement('p', null, 'Fallback'),
          }),
        );
      });
      expect(host.querySelector('.vl-streamdown')?.getAttribute('data-animating')).toBe('true');

      mockMatchMedia(true);
      await act(async () => {
        root.render(
          createElement(StreamdownRenderer, {
            text: 'Streaming token... next',
            streaming: true,
            fallback: createElement('p', null, 'Fallback'),
          }),
        );
      });
      // Re-mount cleanly with reduced motion enabled on media query
      act(() => root.unmount());
      const root2 = createRoot(host);
      await act(async () => {
        root2.render(
          createElement(StreamdownRenderer, {
            text: 'Streaming reduced',
            streaming: true,
            fallback: createElement('p', null, 'Fallback'),
          }),
        );
      });
      expect(host.querySelector('.vl-streamdown')?.getAttribute('data-animating')).toBe('false');
      act(() => root2.unmount());
    } finally {
      host.remove();
    }
  });

  it('falls back to fallback on Streamdown render error and recovers when clean text is passed', async () => {
    vi.resetModules();
    vi.doMock('streamdown', () => ({
      Streamdown: ({ children }: { children: string }) => {
        if (children.includes('THROW_ERROR')) {
          throw new Error('Simulated Streamdown failure');
        }
        return createElement('div', { 'data-testid': 'streamdown-ok' }, children);
      },
    }));

    const { default: MockedRenderer } = await import('../../src/components/StreamdownRenderer');
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await act(async () => {
        root.render(
          createElement(MockedRenderer, {
            text: 'THROW_ERROR payload',
            streaming: false,
            fallback: createElement('p', { 'data-testid': 'safe-fallback' }, 'Safe literal fallback'),
          }),
        );
      });

      expect(host.querySelector('[data-testid="safe-fallback"]')?.textContent).toBe('Safe literal fallback');
      expect(host.querySelector('[data-testid="streamdown-ok"]')).toBeNull();

      await act(async () => {
        root.render(
          createElement(MockedRenderer, {
            text: 'Clean markdown text',
            streaming: false,
            fallback: createElement('p', { 'data-testid': 'safe-fallback' }, 'Safe literal fallback'),
          }),
        );
      });

      expect(host.querySelector('[data-testid="safe-fallback"]')).toBeNull();
      expect(host.querySelector('[data-testid="streamdown-ok"]')?.textContent).toBe('Clean markdown text');
    } finally {
      errorSpy.mockRestore();
      vi.doUnmock('streamdown');
      act(() => root.unmount());
      host.remove();
    }
  });
});
