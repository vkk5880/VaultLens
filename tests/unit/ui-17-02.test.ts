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

describe('UI-17.02 landing feature sections', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('renders all 6 Bento feature cards, privacy architecture summary, FAQ disclosures, and footer CTA with semantic h2/h3 headings', () => {
    const onLaunch = vi.fn();
    const view = renderIntoBody(createElement(LandingPage, { onLaunch }));

    try {
      // Every header jump link resolves to a concrete section landmark id
      for (const id of ['features', 'privacy', 'architecture', 'faq']) {
        const target = view.host.querySelector(`#${id}`);
        expect(target, `Expected section #${id} to exist`).not.toBeNull();
        expect(target?.querySelector('h2')).not.toBeNull();
      }

      // 6-card Bento grid with semantic h3 headings
      const featuresSection = view.host.querySelector('#features')!;
      const bentoHeadings = Array.from(
        featuresSection.querySelectorAll('article h3'),
      ).map(h => h.textContent?.trim());

      expect(bentoHeadings).toEqual([
        'Device-Only Default & Privacy HUD',
        'On-Device Gemini Nano + Reviewed Cloud Consent',
        'Deterministic CSV/Workbook Decimal Analytics',
        'Independent AES-GCM Encrypted Vault',
        'Markdown Notes, PDF & Citation Lineage',
        'Offline-First Static Shell & Encrypted .vlbak Recovery',
      ]);

      // Accessible FAQ (<details>/<summary>) with semantic h3 headings
      const faqSection = view.host.querySelector('#faq')!;
      const detailsList = Array.from(
        faqSection.querySelectorAll<HTMLDetailsElement>('details'),
      );
      expect(detailsList.length).toBeGreaterThanOrEqual(4);
      for (const detailsEl of detailsList) {
        const summary = detailsEl.querySelector('summary');
        expect(summary).not.toBeNull();
        expect(summary?.querySelector('h3')?.textContent?.trim().length).toBeGreaterThan(0);
      }

      // Footer includes bottom Launch workspace CTA invoking onLaunch
      const footer = view.host.querySelector('footer');
      expect(footer).not.toBeNull();
      const footerLaunchBtn = Array.from(
        footer!.querySelectorAll<HTMLButtonElement>('button'),
      ).find(btn => btn.textContent?.trim() === 'Launch workspace');
      expect(footerLaunchBtn).toBeDefined();

      act(() => {
        footerLaunchBtn!.click();
      });
      expect(onLaunch).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('explicitly badges hardware, browser, and release prerequisites for all conditional or optional capabilities without claiming default activation', () => {
    const view = renderIntoBody(
      createElement(LandingPage, { onLaunch: () => {} }),
    );

    try {
      const privacySection = view.host.querySelector('#privacy');
      expect(privacySection).not.toBeNull();

      const matrixRows = Array.from(
        privacySection!.querySelectorAll('[data-capability-row]'),
      );
      expect(matrixRows.length).toBeGreaterThanOrEqual(5);
      for (const row of matrixRows) {
        expect(row.querySelector('.vl-pill')).not.toBeNull();
      }

      const privacyText = privacySection!.textContent ?? '';
      expect(privacyText).toContain('Prompt API');
      expect(privacyText).toContain('Gemini Nano');
      expect(privacyText).toContain('encrypted sync');
      expect(privacyText).toContain('public media');
      expect(privacyText).toContain('aggregate');
      expect(privacyText).toContain('local speech');
      expect(privacyText).toContain('Gemini Live');
      expect(privacyText).toMatch(/disabled by default|separate.*gate|requires/i);

      // Zero mock chat inputs, textareas, or fake live demo forms on static landing page
      expect(view.host.querySelectorAll('textarea, input, form')).toHaveLength(0);
    } finally {
      view.unmount();
    }
  });

  it('contains zero remote http(s) image, font, link, iframe, or script tags in DOM or CSS', () => {
    const view = renderIntoBody(
      createElement(LandingPage, { onLaunch: () => {} }),
    );

    try {
      expect(
        view.host.querySelectorAll('img, script, iframe, link, video, audio'),
      ).toHaveLength(0);

      for (const el of Array.from(view.host.querySelectorAll('*'))) {
        for (const attr of el.getAttributeNames()) {
          const val = el.getAttribute(attr) ?? '';
          expect(val).not.toMatch(/^https?:\/\//i);
        }
      }

      const css = readFileSync(LANDING_CSS_PATH, 'utf8');
      expect(css).not.toMatch(/@import/i);
      expect(css).not.toMatch(/font-face/i);
      expect(css).not.toMatch(/https?:\/\//i);
    } finally {
      view.unmount();
    }
  });
});
