// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Source } from '../../src/core/contracts/domain';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { Turn } from '../../src/core/storage/schema';
import { ResponseFacts } from '../../src/components/ResponseFacts';
import { RichResponse } from '../../src/components/RichResponse';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type BoundMetricStripBlock = Extract<BoundResponseBlock, { kind: 'metric-strip' }>;
type BoundCalloutBlock = Extract<BoundResponseBlock, { kind: 'callout' }>;

function makeSource(profileId: string, revision = 2): Source {
  return {
    id: crypto.randomUUID(),
    profileId,
    revision,
    policyVersion: 1,
  };
}

function makeMockWorkspace(overrides: Partial<LocalWorkspace> = {}): LocalWorkspace {
  return {
    resolveChatSource: vi.fn(async () => ({
      title: 'Q1 Budget Policy',
      text: 'Verified quarterly threshold excerpt.',
      partial: false,
      page: 4,
      revision: 2,
    })),
    ...overrides,
  } as unknown as LocalWorkspace;
}

describe('UI-19.12 kpi metric strip, comparison callout and source cards', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('renders metric-strip with verbatim tabular strings, currency/units, captions, and Exact Computed vs Illustrative pills', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 2);
    const exactBlock: BoundMetricStripBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'metric-strip',
      title: 'Department Totals',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [src],
      items: [
        {
          label: 'Total Spend',
          value: '12345.67',
          scale: 2,
          unit: null,
          currency: 'USD',
          denominator: '48',
          caption: 'Q1 Ledger',
        },
        {
          label: 'Avg Unit Rate',
          value: '0.000500',
          scale: 6,
          unit: 'kg',
          currency: null,
          rounded: true,
        },
      ],
    };

    const illustrativeBlock: BoundMetricStripBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'metric-strip',
      title: 'Projected Range',
      observed: 'IN_CLOUD',
      grounding: 'illustrative',
      sources: [],
      items: [
        {
          label: 'Estimated Target',
          value: '5000',
          scale: 0,
          unit: 'pts',
          currency: null,
        },
      ],
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(ResponseFacts, { block: exactBlock }));
      });

      const tiles = host.querySelectorAll('.vl-metric-tile');
      expect(tiles).toHaveLength(2);
      expect(tiles[0]?.textContent).toContain('Total Spend');
      expect(tiles[0]?.textContent).toContain('12345.67');
      expect(tiles[0]?.textContent).toContain('USD');
      expect(tiles[0]?.textContent).toContain('Q1 Ledger');
      expect(tiles[0]?.textContent).toContain('48');
      expect(tiles[0]?.textContent).toContain('Exact Computed');
      expect(tiles[0]?.querySelector('.vl-tabular')).not.toBeNull();
      expect(tiles[1]?.textContent).toContain('0.000500');
      expect(tiles[1]?.textContent).toContain('kg');
      expect(tiles[1]?.textContent).toContain('Rounded');

      await act(async () => {
        root.render(createElement(ResponseFacts, { block: illustrativeBlock }));
      });
      expect(host.textContent).toContain('Estimated Target');
      expect(host.textContent).toContain('5000');
      expect(host.textContent).toContain('Illustrative');
      expect(host.textContent).not.toContain('Exact Computed');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('sanitizes callout matrix and summary items via safeInline with zero active links/HTML', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 1);
    const comparisonCallout: BoundCalloutBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'callout',
      variant: 'comparison',
      title: 'Policy Comparison',
      columns: ['Criterion', '**Local**', '*Cloud*'],
      rows: [
        ['Payload', '`device-only`', 'Reviewed explicit payload'],
        ['Literal safety', 'Keep <script>alert(1)</script> inert', '[bad](javascript:alert(1))'],
      ],
      observed: 'ON_DEVICE',
      grounding: 'cited-source',
      sources: [src],
    };

    const summaryCallout: BoundCalloutBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'callout',
      variant: 'summary',
      title: 'Key Takeaway',
      items: [
        '**Verified:** `Device Only` keeps local context on device.',
        'Hostile literal: <img onerror=1>',
      ],
      observed: 'ON_DEVICE',
      grounding: 'illustrative',
      sources: [],
    };

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(ResponseFacts, { block: comparisonCallout }));
      });

      expect(host.querySelector('script, a, img, iframe')).toBeNull();
      expect(host.querySelector('th strong')?.textContent).toBe('Local');
      expect(host.querySelector('th em')?.textContent).toBe('Cloud');
      expect(host.querySelector('td code')?.textContent).toBe('device-only');
      expect(host.textContent).toContain('<script>alert(1)</script>');
      expect(host.textContent).toContain('[bad](javascript:alert(1))');
      expect(host.textContent).toContain('Cited Source');

      await act(async () => {
        root.render(createElement(ResponseFacts, { block: summaryCallout }));
      });
      expect(host.querySelector('script, a, img, iframe')).toBeNull();
      expect(host.querySelector('li strong')?.textContent).toBe('Verified:');
      expect(host.querySelector('li code')?.textContent).toBe('Device Only');
      expect(host.textContent).toContain('<img onerror=1>');
      expect(host.textContent).toContain('Illustrative');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('resolves SourceViewer citations strictly against turn.evidence, fails closed on stale/unavailable sources, and clears on lockEpoch change', async () => {
    const profileId = crypto.randomUUID();
    const validSource = makeSource(profileId, 2);
    const calloutBlock: BoundCalloutBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'callout',
      variant: 'summary',
      title: 'Cited Policy Summary',
      items: ['Quarterly sign-off applies above 1000 USD.'],
      observed: 'ON_DEVICE',
      grounding: 'cited-source',
      sources: [validSource],
    };
    const turn: Turn = {
      id: crypto.randomUUID(),
      parentId: crypto.randomUUID(),
      branchId: crypto.randomUUID(),
      role: 'assistant',
      text: 'Summary prose.',
      status: 'complete',
      evidence: [validSource],
      blocks: [calloutBlock],
    };

    const resolveChatSource = vi
      .fn()
      .mockResolvedValueOnce({
        title: 'Q1 Budget Policy',
        text: 'Secret-free excerpt line',
        partial: false,
        page: 4,
        revision: 2,
      })
      .mockResolvedValueOnce(null);

    const workspace = makeMockWorkspace({ resolveChatSource });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(RichResponse, {
            turn,
            workspace,
            threadId: 'thread-1',
            revision: 1,
            lockEpoch: 0,
          }),
        );
      });

      const sourceBtn = Array.from(host.querySelectorAll('.vl-source-chip')).find(btn =>
        btn.textContent?.includes('Source 1'),
      ) as HTMLButtonElement | undefined;
      expect(sourceBtn).toBeDefined();

      await act(async () => {
        sourceBtn!.click();
        await Promise.resolve();
      });
      expect(host.textContent).toContain('Q1 Budget Policy');
      expect(host.textContent).toContain('Secret-free excerpt line');

      // Increment lockEpoch -> SourceViewer closes and wipes excerpt immediately
      await act(async () => {
        root.render(
          createElement(RichResponse, {
            turn,
            workspace,
            threadId: 'thread-1',
            revision: 1,
            lockEpoch: 1,
          }),
        );
        await Promise.resolve();
      });
      expect(host.textContent).not.toContain('Secret-free excerpt line');

      // Re-opening when source is stale/deleted (returns null) fails closed
      const sourceBtnAfterLock = Array.from(host.querySelectorAll('.vl-source-chip')).find(btn =>
        btn.textContent?.includes('Source 1'),
      ) as HTMLButtonElement | undefined;
      await act(async () => {
        sourceBtnAfterLock!.click();
        await Promise.resolve();
      });
      expect(host.textContent).toContain('Source unavailable or changed.');
      expect(host.textContent).not.toContain('Secret-free excerpt line');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
