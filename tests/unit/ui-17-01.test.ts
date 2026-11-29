// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LandingPage } from '../../src/components/LandingPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LANDING_CSS_PATH = resolve('src/components/landing.css');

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

describe('UI-17.01 public landing page hero and navigation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('renders hero headline, Device Only pill, accessible section nav, and local architecture diagram without touching IndexedDB or network APIs', () => {
    const onLaunch = vi.fn();
    const fetchSpy = vi.fn(() => {
      throw new Error('Unexpected fetch during LandingPage render');
    });
    vi.stubGlobal('fetch', fetchSpy);

    let idbAccessCount = 0;
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      get() {
        idbAccessCount += 1;
        throw new Error('LandingPage must not touch indexedDB');
      },
    });

    let view: ReturnType<typeof renderIntoBody> | undefined;
    try {
      view = renderIntoBody(createElement(LandingPage, { onLaunch }));

      const heading = view.host.querySelector('h1.vl-heading-welcome');
      expect(heading?.textContent).toBe('Your knowledge. Your AI. Your control.');

      expect(view.host.textContent).toContain('Device Only by default');
      expect(view.host.querySelector('.vl-pill--privacy')).not.toBeNull();

      const nav = view.host.querySelector('nav[aria-label]');
      expect(nav).not.toBeNull();
      const navLinks = Array.from(nav!.querySelectorAll<HTMLAnchorElement>('a[href]'));
      expect(navLinks.map(link => ({
        text: link.textContent?.trim(),
        href: link.getAttribute('href'),
      }))).toEqual([
        { text: 'Features', href: '#features' },
        { text: 'Privacy', href: '#privacy' },
        { text: 'Architecture', href: '#architecture' },
        { text: 'FAQ', href: '#faq' },
      ]);

      // Architectural preview diagram covers all 3 pillars locally
      const architectureSection = view.host.querySelector('#architecture');
      expect(architectureSection).not.toBeNull();
      expect(architectureSection?.querySelector('svg')).not.toBeNull();
      expect(architectureSection?.textContent).toContain('On-Device Vault & Knowledge');
      expect(architectureSection?.textContent).toContain('Deterministic DuckDB/Decimal Engine');
      expect(architectureSection?.textContent).toContain('Explicit Consent Gate');

      expect(idbAccessCount).toBe(0);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      view?.unmount();
      if (originalDescriptor) {
        Object.defineProperty(globalThis, 'indexedDB', originalDescriptor);
      } else {
        Reflect.deleteProperty(globalThis, 'indexedDB');
      }
      vi.unstubAllGlobals();
    }
  });

  it('invokes onLaunch once per Launch workspace click in both header and hero CTAs', () => {
    const onLaunch = vi.fn();
    const view = renderIntoBody(createElement(LandingPage, { onLaunch }));

    try {
      const launchButtons = Array.from(
        view.host.querySelectorAll<HTMLButtonElement>('button'),
      ).filter(btn => btn.textContent?.trim() === 'Launch workspace');

      expect(launchButtons.length).toBeGreaterThanOrEqual(2);

      act(() => {
        launchButtons[0]!.click();
      });
      expect(onLaunch).toHaveBeenCalledTimes(1);

      act(() => {
        launchButtons[1]!.click();
      });
      expect(onLaunch).toHaveBeenCalledTimes(2);
    } finally {
      view.unmount();
    }
  });

  it('contains zero external asset URLs, auto-prefetch hints, or heading truncation overrides, and guards optional repositoryUrl safely', () => {
    const onLaunch = vi.fn();
    const view = renderIntoBody(createElement(LandingPage, { onLaunch }));

    try {
      expect(view.host.querySelectorAll('img, script, iframe, link')).toHaveLength(0);

      const allElements = Array.from(view.host.querySelectorAll('*'));
      for (const el of allElements) {
        for (const attr of el.getAttributeNames()) {
          const val = el.getAttribute(attr) ?? '';
          expect(val).not.toMatch(/^https?:\/\//i);
          expect(val).not.toMatch(/^javascript:/i);
        }
      }
    } finally {
      view.unmount();
    }

    // Unsafe javascript: repositoryUrl is rejected and falls back to local anchor
    const unsafeView = renderIntoBody(
      createElement(LandingPage, {
        onLaunch,
        repositoryUrl: 'javascript:alert(1)',
      }),
    );
    try {
      const secondaryLink = unsafeView.host.querySelector<HTMLAnchorElement>(
        '.vl-landing__secondary-link',
      );
      expect(secondaryLink?.getAttribute('href')).toBe('#architecture');
    } finally {
      unsafeView.unmount();
    }

    // Valid https:// repositoryUrl renders safely with rel="noopener noreferrer" and no prefetch tags
    const safeView = renderIntoBody(
      createElement(LandingPage, {
        onLaunch,
        repositoryUrl: 'https://example.com/vaultlens',
      }),
    );
    try {
      const secondaryLink = safeView.host.querySelector<HTMLAnchorElement>(
        '.vl-landing__secondary-link',
      );
      expect(secondaryLink?.getAttribute('href')).toBe('https://example.com/vaultlens');
      expect(secondaryLink?.getAttribute('rel')).toBe('noopener noreferrer');
      expect(secondaryLink?.getAttribute('referrerpolicy')).toBe('no-referrer');
      expect(safeView.host.querySelectorAll('link[rel*="prefetch"], link[rel*="preconnect"]')).toHaveLength(0);
    } finally {
      safeView.unmount();
    }

    const css = readFileSync(LANDING_CSS_PATH, 'utf8');
    expect(css).not.toMatch(/@import/i);
    expect(css).not.toMatch(/url\(\s*['"]?https?:/i);
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('--touch-target-min');
  });
});
