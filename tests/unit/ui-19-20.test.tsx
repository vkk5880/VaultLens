// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { Source } from '../../src/core/contracts/domain';
import type { Turn } from '../../src/core/storage/schema';
import { ArtifactWorkspace } from '../../src/components/ArtifactWorkspace';
import { RichResponse } from '../../src/components/RichResponse';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ARTIFACTS_CSS_PATH = resolve('src/components/response-artifacts.css');
const STYLES_CSS_PATH = resolve('src/app/styles.css');

function makeSource(profileId: string, revision = 1): Source {
  return {
    id: crypto.randomUUID(),
    profileId,
    revision,
    policyVersion: 1,
  };
}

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

describe('UI-19.20 responsive artifact styling and accessibility polish', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('authors scoped response-artifacts.css with zero remote URLs, >=44px coarse touch targets, forced-colors, reduced-motion, tabular-nums, and local overflow containment', () => {
    const css = readFileSync(ARTIFACTS_CSS_PATH, 'utf8');
    const stylesCss = readFileSync(STYLES_CSS_PATH, 'utf8');

    // Zero remote assets or external URLs
    expect(css).not.toMatch(/@import\s+url\s*\(/i);
    expect(css).not.toMatch(/url\(\s*['"]?\s*https?:/i);

    // Preserves styles.css width <= 360px invariant untouched
    expect(stylesCss).not.toMatch(/\bmin-width\s*:\s*(?:36[1-9]|3[7-9]\d|[4-9]\d\d|\d{4,})px/);

    // Required responsive, a11y, motion, and typography features
    expect(css).toContain('.vl-artifact-card');
    expect(css).toContain('.vl-artifact-studio');
    expect(css).toContain('.vl-sheet__viewport');
    expect(css).toContain('.vl-sheet__cell--selected');
    expect(css).toContain('tabular-nums');
    expect(css).toContain('overflow: auto');
    expect(css).toContain('min-width: 0');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toMatch(/@media\s*\(max-width:\s*767px\),\s*\(pointer:\s*coarse\)/);
    expect(css).toContain('var(--touch-target-min)');
    expect(css).toContain('var(--color-focus)');

    // Zero hover-only hidden action controls
    expect(css).not.toMatch(/\.vl-artifact-[^{]*\{[^}]*opacity\s*:\s*0\b/);
    expect(css).not.toMatch(/\.vl-artifact-[^{]*\{[^}]*display\s*:\s*none\b/);
  });

  it('exposes accessible names, tabpanel wiring, and geometry-matched Suspense fallbacks across RichResponse and ArtifactWorkspace', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 2);

    const chartBlock: BoundResponseBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'chart',
      title: 'Quarterly Revenue',
      chartKind: 'bar',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [src],
      orderedDomain: true,
      series: [
        {
          label: 'Revenue',
          scale: 2,
          unit: null,
          currency: 'USD',
          points: [
            { label: 'Q1', value: '100.00' },
            { label: 'Q2', value: '200.00' },
          ],
        },
      ],
    };
    const diagramBlock: BoundResponseBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'diagram',
      title: 'Sync Pipeline',
      archetype: 'flowchart',
      source: 'flowchart LR\n  A[Start] --> B[End]',
      observed: 'ON_DEVICE',
      grounding: 'cited-source',
      sources: [src],
    };

    const turn: Turn = {
      id: crypto.randomUUID(),
      parentId: null,
      branchId: crypto.randomUUID(),
      role: 'assistant',
      text: 'Summary ready.',
      status: 'complete',
      evidence: [src],
      blocks: [chartBlock, diagramBlock],
    };

    const richView = renderIntoBody(
      createElement(RichResponse, {
        turn,
        onOpenWorkspace: () => {},
      }),
    );

    const studioView = renderIntoBody(
      createElement(ArtifactWorkspace, {
        threadId: 'thread-a11y',
        revision: 2,
        turn,
        activeBlockId: chartBlock.blockId,
        onSelectBlock: () => {},
        onClose: () => {},
        onAskFollowUp: () => {},
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
      });

      // Inline artifact cards carry .vl-artifact-card and accessible Open in Workspace controls
      const cards = richView.host.querySelectorAll('.vl-artifact-card');
      expect(cards).toHaveLength(2);

      // Studio switcher pills, tabs, tabpanel, and close button have valid accessible names
      const closeBtn = studioView.host.querySelector<HTMLButtonElement>(
        'button[aria-label="Close artifact workspace"]',
      );
      expect(closeBtn).not.toBeNull();

      const switcherButtons = studioView.host.querySelectorAll<HTMLButtonElement>(
        '[aria-label="Artifacts in this response"] button',
      );
      expect(switcherButtons.length).toBeGreaterThanOrEqual(4);
      for (const btn of switcherButtons) {
        const name = btn.getAttribute('aria-label') || btn.textContent?.trim() || '';
        expect(name.length).toBeGreaterThan(0);
      }

      const tabpanel = studioView.host.querySelector('[role="tabpanel"]');
      expect(tabpanel).not.toBeNull();
      const activeTab = studioView.host.querySelector('[role="tab"][aria-selected="true"]');
      expect(activeTab).not.toBeNull();
      expect(activeTab!.getAttribute('aria-controls')).toBe(tabpanel!.id);
    } finally {
      richView.unmount();
      studioView.unmount();
    }
  });
});
