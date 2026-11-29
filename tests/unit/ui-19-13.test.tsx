// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { Turn } from '../../src/core/storage/schema';
import { ResponseDiagram, parseDiagramOutline } from '../../src/components/ResponseDiagram';
import { RichResponse } from '../../src/components/RichResponse';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type BoundDiagramBlock = Extract<BoundResponseBlock, { kind: 'diagram' }>;

function makeDiagramBlock(overrides: Partial<BoundDiagramBlock> = {}): BoundDiagramBlock {
  return {
    version: 1,
    blockId: crypto.randomUUID(),
    kind: 'diagram',
    title: 'Approval Workflow',
    archetype: 'flowchart',
    source: [
      'flowchart LR',
      '  Draft["Local Draft"] -->|Review| Check["Consent Check"]',
      '  Check -->|Approve| Send["Authorized Send"]',
    ].join('\n'),
    observed: 'ON_DEVICE',
    grounding: 'illustrative',
    sources: [],
    ...overrides,
  };
}

describe('UI-19.13 safe interactive diagram viewer', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders Visual | Outline switch, clamps zoom to [50%, 250%], resets on Reset, and exposes focusable Outline items', async () => {
    const block = makeDiagramBlock();
    const outline = parseDiagramOutline(block.source, block.archetype);
    expect(outline.nodes.length).toBeGreaterThanOrEqual(3);
    expect(outline.edges.length).toBe(2);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(ResponseDiagram, { block, mode: 'inline' }));
        await Promise.resolve();
      });

      const tablist = host.querySelector('[role="tablist"]');
      expect(tablist).not.toBeNull();
      const tabs = Array.from(host.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
      expect(tabs.map(t => t.textContent?.trim())).toEqual(['Visual', 'Outline']);
      expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');

      // Archetype pill shown
      expect(host.textContent).toContain('Flowchart');

      const readout = host.querySelector('.vl-diagram__zoom-readout');
      expect(readout?.textContent).toBe('100%');

      const zoomInBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Zoom in'),
      ) as HTMLButtonElement;
      const zoomOutBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Zoom out'),
      ) as HTMLButtonElement;
      const resetBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.trim() === 'Reset',
      ) as HTMLButtonElement;

      // Zoom out repeatedly -> clamps at 50% floor
      for (let i = 0; i < 6; i++) {
        await act(async () => {
          zoomOutBtn.click();
        });
      }
      expect(readout?.textContent).toBe('50%');
      expect(zoomOutBtn.disabled).toBe(true);

      // Zoom in repeatedly -> clamps at 250% ceiling
      for (let i = 0; i < 12; i++) {
        await act(async () => {
          zoomInBtn.click();
        });
      }
      expect(readout?.textContent).toBe('250%');
      expect(zoomInBtn.disabled).toBe(true);

      // Scroll viewport then Reset -> restores 100% and origin (0, 0)
      const viewport = host.querySelector('.vl-diagram__viewport') as HTMLElement;
      expect(viewport).not.toBeNull();
      viewport.scrollLeft = 45;
      viewport.scrollTop = 30;
      await act(async () => {
        resetBtn.click();
      });
      expect(readout?.textContent).toBe('100%');
      expect(viewport.scrollLeft).toBe(0);
      expect(viewport.scrollTop).toBe(0);

      // Switch to Outline tab -> exposes keyboard-focusable node and edge items + source fallback
      await act(async () => {
        tabs[1]!.click();
      });
      expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
      const outlineItems = Array.from(
        host.querySelectorAll('.vl-diagram__outline-item'),
      ) as HTMLElement[];
      expect(outlineItems.length).toBeGreaterThanOrEqual(5);
      outlineItems[0]!.focus();
      expect(document.activeElement).toBe(outlineItems[0]);
      expect(host.textContent).toContain('Local Draft');
      expect(host.textContent).toContain('Authorized Send');
      expect(host.querySelector('pre code')?.textContent).toContain('flowchart LR');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('refuses visual Mermaid execution for unsafe directives, click handlers, HTML tags, or URL schemes and renders inert fallback', async () => {
    const unsafeSources = [
      '%%{init: {"theme": "dark"}}%%\nflowchart TD\n  A --> B',
      'flowchart TD\n  A --> B\n  click A "https://evil.test"',
      'flowchart TD\n  A["<script>alert(1)</script>"] --> B',
      'flowchart TD\n  A["https://evil.test/exfil"] --> B',
    ];

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      for (const unsafeSource of unsafeSources) {
        const unsafeBlock = makeDiagramBlock({ source: unsafeSource });
        await act(async () => {
          root.render(createElement(ResponseDiagram, { block: unsafeBlock }));
          await Promise.resolve();
        });

        expect(host.querySelector('.vl-diagram__viewport')).toBeNull();
        expect(host.querySelector('script, a, iframe')).toBeNull();
        expect(host.querySelector('pre code')?.textContent).toBe(unsafeSource);
        expect(host.textContent).toContain('blocked');
      }
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('integrates ResponseDiagram inside RichResponse for completed diagram blocks', async () => {
    const block = makeDiagramBlock({
      archetype: 'sequence',
      title: 'Consent Handshake',
      source: 'sequenceDiagram\n  User->>Host: Approve\n  Host->>Model: Dispatch',
    });
    const turn: Turn = {
      id: crypto.randomUUID(),
      parentId: crypto.randomUUID(),
      branchId: crypto.randomUUID(),
      role: 'assistant',
      text: 'Sequence diagram below.',
      status: 'complete',
      evidence: [],
      blocks: [block],
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(RichResponse, { turn, onOpenWorkspace: vi.fn() }));
        await Promise.resolve();
      });

      expect(host.textContent).toContain('Consent Handshake');
      expect(host.textContent).toContain('Sequence');
      expect(host.querySelector('.vl-diagram')).not.toBeNull();
      expect(host.querySelector('.vl-diagram__viewport')).not.toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
