// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsChart } from '../../src/components/AnalyticsChart';
import { RichResponse } from '../../src/components/RichResponse';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { Turn } from '../../src/core/storage/schema';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

type BoundChartBlock = Extract<BoundResponseBlock, { kind: 'chart' }>;

function makeMultiSeriesResult(): AnalyticsResult {
  const manifest: DatasetManifest = {
    version: 1,
    source: { id: DOC_ID, profileId: PROFILE_ID, revision: 5, policyVersion: 1 },
    hash: 'd'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Budget', type: 'decimal', scale: 4, unit: null, currency: 'USD' },
      { id: 'c3', label: 'Actual', type: 'decimal', scale: 4, unit: null, currency: 'USD' },
    ],
    rowCount: 9,
    rejected: [],
    partial: false,
    nullCounts: [0, 0, 0],
  };

  return {
    version: 1,
    manifest,
    query: {
      version: 1,
      datasetId: DOC_ID,
      revision: 5,
      filters: [],
      groups: ['c1'],
      aggregates: [
        { op: 'sum', column: 'c2' },
        { op: 'sum', column: 'c3' },
      ],
      order: [],
      limit: 50,
    },
    filteredRows: '9',
    groupCount: '3',
    truncated: false,
    rows: [
      {
        groups: ['Engineering'],
        aggregates: [
          { value: '1250.5000', denominator: '4' },
          { value: '1190.2500', denominator: '4' },
        ],
        filteredRows: '4',
      },
      {
        groups: ['Operations'],
        aggregates: [
          { value: '840.0000', denominator: '3' },
          { value: '865.1250', denominator: '3' },
        ],
        filteredRows: '3',
      },
      {
        groups: ['Security'],
        aggregates: [
          { value: '410.7500', denominator: '2' },
          { value: '405.0000', denominator: '2' },
        ],
        filteredRows: '2',
      },
    ],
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
    rerender: (next: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-19.11 interactive chart scrubber, legend filter and inline view switch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('supports pointer hover and ArrowRight/ArrowLeft/Home/End/Escape crosshair scrubbing with verbatim Decimal strings, unit, scale, and denominator', () => {
    const result = makeMultiSeriesResult();
    const view = renderIntoBody(
      createElement(AnalyticsChart, { result, kind: 'bar', aggregate: 0 }),
    );

    try {
      // Single-series bar preserves exact plotted rect count = 3 (no extra SVG rects/circles/polylines)
      const rects = Array.from(view.host.querySelectorAll('svg rect'));
      expect(rects).toHaveLength(3);
      expect(view.host.querySelectorAll('svg circle')).toHaveLength(0);
      expect(view.host.querySelectorAll('svg polyline')).toHaveLength(0);

      // Hover second bar ('Operations') -> SVG <line> crosshair + HTML callout with verbatim 840.0000, USD, scale 4, n = 3
      act(() => {
        rects[1]!.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });

      const crosshair = view.host.querySelector('svg line[data-chart-crosshair="true"]');
      expect(crosshair).not.toBeNull();
      const callout = view.host.querySelector('[data-chart-callout="true"]');
      expect(callout).not.toBeNull();
      expect(callout?.textContent).toContain('Operations');
      expect(callout?.textContent).toContain('840.0000');
      expect(callout?.textContent).toContain('USD');
      expect(callout?.textContent).toContain('scale 4');
      expect(callout?.textContent).toContain('n = 3');

      // Keyboard navigation on focusable chart figure: Home -> ArrowRight -> End -> ArrowLeft -> Escape
      const scrubberTarget = view.host.querySelector(
        '.vl-analytics-chart-figure[tabindex="0"]',
      ) as HTMLElement | null;
      expect(scrubberTarget).not.toBeNull();
      scrubberTarget!.focus();

      act(() => {
        scrubberTarget!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
      });
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        'Engineering',
      );
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        '1250.5000',
      );
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        'n = 4',
      );

      // Polite live region announces keyboard step
      const liveReadout = view.host.querySelector('[data-chart-live="true"]');
      expect(liveReadout?.getAttribute('aria-live')).toBe('polite');
      expect(liveReadout?.textContent).toContain('Engineering');
      expect(liveReadout?.textContent).toContain('1250.5000');

      act(() => {
        scrubberTarget!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }),
        );
      });
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        'Operations',
      );
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        '840.0000',
      );

      act(() => {
        scrubberTarget!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      });
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        'Security',
      );
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        '410.7500',
      );
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        'n = 2',
      );

      act(() => {
        scrubberTarget!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
        );
      });
      expect(view.host.querySelector('[data-chart-callout="true"]')?.textContent).toContain(
        'Operations',
      );

      act(() => {
        scrubberTarget!.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
      });
      expect(view.host.querySelector('svg line[data-chart-crosshair="true"]')).toBeNull();

      // Re-verify plotted SVG mark count unchanged
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(3);
    } finally {
      view.unmount();
    }
  });

  it('toggles multi-series aria-pressed legend pills while keeping at least one series active and leaving table values untouched', () => {
    const result = makeMultiSeriesResult();
    const view = renderIntoBody(
      createElement(AnalyticsChart, { result, kind: 'grouped-bar' }),
    );

    try {
      // Zero auxiliary <svg> before chart <svg>
      expect(view.host.querySelectorAll('svg')).toHaveLength(1);
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(6);
      expect(view.host.textContent).toContain('Legend filter affects chart display only');

      const legendBtns = Array.from(
        view.host.querySelectorAll('button[aria-pressed]'),
      ) as HTMLButtonElement[];
      expect(legendBtns).toHaveLength(2);
      expect(legendBtns[0]?.getAttribute('aria-pressed')).toBe('true');
      expect(legendBtns[1]?.getAttribute('aria-pressed')).toBe('true');

      // Deselect first series -> 3 rects remain (only second series plotted)
      act(() => {
        legendBtns[0]!.click();
      });
      expect(legendBtns[0]?.getAttribute('aria-pressed')).toBe('false');
      expect(legendBtns[1]?.getAttribute('aria-pressed')).toBe('true');
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(3);

      // Attempting to hide the last active series is prevented -> stays active with 3 rects
      act(() => {
        legendBtns[1]!.click();
      });
      expect(legendBtns[1]?.getAttribute('aria-pressed')).toBe('true');
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(3);

      // Authoritative table values remain completely untouched
      expect(view.host.textContent).toContain('1250.5000');
      expect(view.host.textContent).toContain('1190.2500');

      // Re-enabling first series restores all 6 rects
      act(() => {
        legendBtns[0]!.click();
      });
      expect(legendBtns[0]?.getAttribute('aria-pressed')).toBe('true');
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(6);
    } finally {
      view.unmount();
    }
  });

  it('wires RichResponse chart cards with inline Chart | Table segmented UiTabs over identical bound data', () => {
    const chartBlock: BoundChartBlock = {
      version: 1,
      blockId: '66666666-6666-4666-8666-666666666666',
      kind: 'chart',
      title: 'Department Variance',
      chartKind: 'grouped-bar',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [],
      orderedDomain: false,
      series: [
        {
          label: 'Budget',
          scale: 4,
          unit: null,
          currency: 'USD',
          points: [
            { label: 'Engineering', value: '1250.5000', denominator: '4' },
            { label: 'Operations', value: '840.0000', denominator: '3' },
          ],
        },
        {
          label: 'Actual',
          scale: 4,
          unit: null,
          currency: 'USD',
          points: [
            { label: 'Engineering', value: '1190.2500', denominator: '4' },
            { label: 'Operations', value: '865.1250', denominator: '3' },
          ],
        },
      ],
      meta: {
        datasetId: DOC_ID,
        revision: 5,
        filteredRows: '7',
        groupCount: '2',
        truncated: false,
        partial: false,
      },
    };

    const turn: Turn = {
      id: '77777777-7777-4777-8777-777777777777',
      parentId: '88888888-8888-4888-8888-888888888888',
      branchId: '99999999-9999-4999-8999-999999999999',
      role: 'assistant',
      text: 'Variance analysis complete.',
      status: 'complete',
      evidence: [],
      blocks: [chartBlock],
    };

    const onOpenWorkspace = vi.fn();
    const view = renderIntoBody(
      createElement(RichResponse, { turn, onOpenWorkspace }),
    );

    try {
      const card = view.host.querySelector('.vl-rich-card');
      expect(card).not.toBeNull();

      const tabs = Array.from(view.host.querySelectorAll('[role="tab"]')) as HTMLButtonElement[];
      expect(tabs.map(t => t.textContent?.trim())).toEqual(['Chart', 'Table']);
      expect(tabs[0]?.getAttribute('aria-selected')).toBe('true');

      // Chart view renders AnalyticsChart SVG
      expect(view.host.querySelector('.vl-analytics-chart-svg')).not.toBeNull();
      expect(view.host.querySelector('.vl-response-table')).toBeNull();

      // Switch to Table view -> renders ResponseTable with identical verbatim decimal strings
      act(() => {
        tabs[1]!.click();
      });
      expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
      expect(view.host.querySelector('.vl-analytics-chart-svg')).toBeNull();
      const table = view.host.querySelector('.vl-response-table');
      expect(table).not.toBeNull();
      expect(table?.textContent).toContain('Engineering');
      expect(table?.textContent).toContain('1250.5000');
      expect(table?.textContent).toContain('1190.2500');
      expect(table?.textContent).toContain('865.1250');

      // Switch back to Chart view -> restores SVG
      act(() => {
        tabs[0]!.click();
      });
      expect(view.host.querySelector('.vl-analytics-chart-svg')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });
});
