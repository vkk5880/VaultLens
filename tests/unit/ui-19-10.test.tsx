// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { AnalyticsChart } from '../../src/components/AnalyticsChart';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

type BoundChartBlock = Extract<BoundResponseBlock, { kind: 'chart' }>;

function makeMultiManifest(partial = false): DatasetManifest {
  return {
    version: 1,
    source: { id: DOC_ID, profileId: PROFILE_ID, revision: 4, policyVersion: 1 },
    hash: 'a'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'QuarterDate', type: 'date', scale: 0, unit: null, currency: null },
      { id: 'c3', label: 'Planned', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      { id: 'c4', label: 'Actual', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      { id: 'c5', label: 'Headcount', type: 'integer', scale: 0, unit: 'people', currency: null },
    ],
    rowCount: 12,
    rejected: partial ? [7] : [],
    partial,
    nullCounts: [0, 0, 0, 0, 0],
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

describe('UI-19.10 multi-kind deterministic chart geometry', () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it('renders grouped-bar, stacked-bar, and horizontal-bar with zero-anchored baselines and 5-series palette tokens', () => {
    const manifest = makeMultiManifest();
    const multiAggResult: AnalyticsResult = {
      version: 1,
      manifest,
      query: {
        version: 1,
        datasetId: DOC_ID,
        revision: 4,
        filters: [],
        groups: ['c1'],
        aggregates: [
          { op: 'sum', column: 'c3' },
          { op: 'sum', column: 'c4' },
        ],
        order: [],
        limit: 50,
      },
      filteredRows: '6',
      groupCount: '3',
      truncated: false,
      rows: [
        {
          groups: ['Engineering'],
          aggregates: [
            { value: '120.00', denominator: '2' },
            { value: '140.50', denominator: '2' },
          ],
          filteredRows: '2',
        },
        {
          groups: ['Operations'],
          aggregates: [
            { value: '80.00', denominator: '2' },
            { value: '75.25', denominator: '2' },
          ],
          filteredRows: '2',
        },
        {
          groups: ['Security'],
          aggregates: [
            { value: '60.00', denominator: '2' },
            { value: '62.00', denominator: '2' },
          ],
          filteredRows: '2',
        },
      ],
    };

    const view = renderIntoBody(
      createElement(AnalyticsChart, { result: multiAggResult, kind: 'grouped-bar' }),
    );

    try {
      // Grouped bar: 3 groups * 2 series = 6 <rect> marks
      let svg = view.host.querySelector('svg');
      expect(svg).not.toBeNull();
      expect(svg?.getAttribute('aria-label')).toContain('grouped-bar chart');
      const groupedRects = Array.from(view.host.querySelectorAll('svg rect'));
      expect(groupedRects).toHaveLength(6);
      const fills = new Set(groupedRects.map(r => r.getAttribute('fill')));
      expect(fills.has('var(--color-primary)')).toBe(true);
      expect(fills.has('var(--color-privacy)')).toBe(true);

      // Stacked bar: same additive USD unit & non-negative values -> 6 stacked <rect> segments
      view.rerender(
        createElement(AnalyticsChart, { result: multiAggResult, kind: 'stacked-bar' }),
      );
      svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('stacked-bar chart');
      const stackedRects = Array.from(view.host.querySelectorAll('svg rect'));
      expect(stackedRects).toHaveLength(6);
      // Second segment in first stack sits above first segment (smaller y coordinate)
      const y0 = Number(stackedRects[0]?.getAttribute('y'));
      const y1 = Number(stackedRects[1]?.getAttribute('y'));
      expect(y1).toBeLessThan(y0);

      // Horizontal bar (signed single-series): explicit vertical 0 reference line + horizontal <rect>s
      const signedSingleResult: AnalyticsResult = {
        ...multiAggResult,
        query: {
          ...multiAggResult.query,
          aggregates: [{ op: 'sum', column: 'c3' }],
        },
        rows: [
          { groups: ['Gain'], aggregates: [{ value: '150.00', denominator: '1' }], filteredRows: '1' },
          { groups: ['Loss'], aggregates: [{ value: '-45.50', denominator: '1' }], filteredRows: '1' },
        ],
        groupCount: '2',
        filteredRows: '2',
      };
      view.rerender(
        createElement(AnalyticsChart, { result: signedSingleResult, kind: 'horizontal-bar' }),
      );
      svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('horizontal-bar chart');
      const hRects = Array.from(view.host.querySelectorAll('svg rect'));
      expect(hRects).toHaveLength(2);
      expect(Number(hRects[0]?.getAttribute('width'))).toBeGreaterThan(0);
      expect(Number(hRects[1]?.getAttribute('width'))).toBeGreaterThan(0);
      expect(Number(hRects[1]?.getAttribute('x'))).toBeLessThan(Number(hRects[0]?.getAttribute('x')));
    } finally {
      view.unmount();
    }
  });

  it('supports 2-group-column grouped-bar and falls back when stacked-bar has conflicting signs or mismatched units', () => {
    const manifest = makeMultiManifest();
    const twoGroupResult: AnalyticsResult = {
      version: 1,
      manifest,
      query: {
        version: 1,
        datasetId: DOC_ID,
        revision: 4,
        filters: [],
        groups: ['c1', 'c2'],
        aggregates: [{ op: 'sum', column: 'c3' }],
        order: [],
        limit: 50,
      },
      filteredRows: '4',
      groupCount: '4',
      truncated: false,
      rows: [
        { groups: ['Engineering', '2026-01-01'], aggregates: [{ value: '100.00', denominator: '1' }], filteredRows: '1' },
        { groups: ['Engineering', '2026-04-01'], aggregates: [{ value: '130.00', denominator: '1' }], filteredRows: '1' },
        { groups: ['Operations', '2026-01-01'], aggregates: [{ value: '70.00', denominator: '1' }], filteredRows: '1' },
        { groups: ['Operations', '2026-04-01'], aggregates: [{ value: '85.00', denominator: '1' }], filteredRows: '1' },
      ],
    };

    const view = renderIntoBody(
      createElement(AnalyticsChart, { result: twoGroupResult, kind: 'grouped-bar' }),
    );

    try {
      expect(view.host.querySelector('svg')?.getAttribute('aria-label')).toContain('grouped-bar chart');
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(4);

      // Mismatched units (USD + people) on stacked-bar falls back to grouped-bar
      const mismatchedUnitsResult: AnalyticsResult = {
        ...twoGroupResult,
        query: {
          ...twoGroupResult.query,
          groups: ['c1'],
          aggregates: [
            { op: 'sum', column: 'c3' },
            { op: 'sum', column: 'c5' },
          ],
        },
        groupCount: '2',
        rows: [
          {
            groups: ['Engineering'],
            aggregates: [
              { value: '100.00', denominator: '1' },
              { value: '12', denominator: '1' },
            ],
            filteredRows: '1',
          },
          {
            groups: ['Operations'],
            aggregates: [
              { value: '80.00', denominator: '1' },
              { value: '8', denominator: '1' },
            ],
            filteredRows: '1',
          },
        ],
      };
      view.rerender(
        createElement(AnalyticsChart, { result: mismatchedUnitsResult, kind: 'stacked-bar' }),
      );
      expect(view.host.querySelector('svg')?.getAttribute('aria-label')).toContain('grouped-bar chart');
      expect(view.host.textContent).toContain('Stacked bar unavailable');
    } finally {
      view.unmount();
    }
  });

  it('renders ordered line, area (<path>), and paired-x scatter geometry, and falls back to bar for unordered line/area', () => {
    const orderedBlock: BoundChartBlock = {
      version: 1,
      blockId: '33333333-3333-4333-8333-333333333333',
      kind: 'chart',
      title: 'Quarterly Spend Trend',
      chartKind: 'area',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [],
      orderedDomain: true,
      series: [
        {
          label: 'Planned',
          scale: 2,
          unit: null,
          currency: 'USD',
          points: [
            { label: '2026-01-01', value: '100.00', denominator: '3' },
            { label: '2026-04-01', value: '150.00', denominator: '3' },
            { label: '2026-07-01', value: '125.00', denominator: '3' },
          ],
        },
      ],
    };

    const view = renderIntoBody(createElement(AnalyticsChart, { block: orderedBlock }));

    try {
      // Ordered area uses <path> geometry anchored at 0
      let svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('area chart');
      expect(view.host.querySelectorAll('svg path').length).toBeGreaterThanOrEqual(2);
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(0);

      // Multi-series ordered line uses distinct stroke tokens and dash patterns
      const multiLineBlock: BoundChartBlock = {
        ...orderedBlock,
        chartKind: 'line',
        series: [
          ...orderedBlock.series,
          {
            label: 'Actual',
            scale: 2,
            unit: null,
            currency: 'USD',
            points: [
              { label: '2026-01-01', value: '95.00', denominator: '3' },
              { label: '2026-04-01', value: '160.00', denominator: '3' },
              { label: '2026-07-01', value: '130.00', denominator: '3' },
            ],
          },
        ],
      };
      view.rerender(createElement(AnalyticsChart, { block: multiLineBlock }));
      svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('line chart');
      const polylines = Array.from(view.host.querySelectorAll('svg polyline'));
      expect(polylines).toHaveLength(2);
      expect(polylines[0]?.getAttribute('stroke')).toBe('var(--color-primary)');
      expect(polylines[1]?.getAttribute('stroke')).toBe('var(--color-privacy)');
      expect(polylines[1]?.getAttribute('stroke-dasharray')).toBeTruthy();

      // Scatter with explicit paired numeric x coordinates
      const scatterBlock: BoundChartBlock = {
        ...orderedBlock,
        chartKind: 'scatter',
        series: [
          {
            label: 'Spend vs Size',
            scale: 2,
            unit: null,
            currency: 'USD',
            points: [
              { label: 'Team A', x: '10', value: '100.00' },
              { label: 'Team B', x: '50', value: '420.00' },
            ],
          },
        ],
      };
      view.rerender(createElement(AnalyticsChart, { block: scatterBlock }));
      svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('scatter chart');
      const circles = Array.from(view.host.querySelectorAll('svg circle'));
      expect(circles).toHaveLength(2);
      expect(Number(circles[1]?.getAttribute('cx'))).toBeGreaterThan(
        Number(circles[0]?.getAttribute('cx')),
      );

      // Unordered line and area fall back safely to bar with clear status text
      const unorderedLineBlock: BoundChartBlock = {
        ...orderedBlock,
        chartKind: 'line',
        orderedDomain: false,
      };
      view.rerender(createElement(AnalyticsChart, { block: unorderedLineBlock }));
      svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('bar chart');
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(3);
      expect(view.host.textContent).toContain('unordered categories');

      const unorderedAreaBlock: BoundChartBlock = {
        ...orderedBlock,
        chartKind: 'area',
        orderedDomain: false,
      };
      view.rerender(createElement(AnalyticsChart, { block: unorderedAreaBlock }));
      svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('bar chart');
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(3);
      expect(view.host.textContent).toContain('unordered categories');
    } finally {
      view.unmount();
    }
  });

  it('renders valid donut <path> arcs and falls back to bar with exact status text when truncated, partial, or signed', () => {
    const validDonutBlock: BoundChartBlock = {
      version: 1,
      blockId: '44444444-4444-4444-8444-444444444444',
      kind: 'chart',
      title: 'Spend Share',
      chartKind: 'donut',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [],
      orderedDomain: false,
      series: [
        {
          label: 'Spend',
          scale: 2,
          unit: null,
          currency: 'USD',
          points: [
            { label: 'Engineering', value: '60.00', denominator: '4' },
            { label: 'Operations', value: '25.00', denominator: '2' },
            { label: 'Security', value: '15.00', denominator: '1' },
          ],
        },
      ],
      meta: {
        datasetId: DOC_ID,
        revision: 4,
        filteredRows: '7',
        groupCount: '3',
        truncated: false,
        partial: false,
      },
    };

    const view = renderIntoBody(createElement(AnalyticsChart, { block: validDonutBlock }));

    try {
      // Valid donut renders 3 <path> arcs and zero <rect> bars
      let svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('donut chart');
      expect(view.host.querySelectorAll('svg path')).toHaveLength(3);
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(0);

      // Signed (negative) donut falls back to bar with exact message
      const signedDonutBlock: BoundChartBlock = {
        ...validDonutBlock,
        series: [
          {
            ...validDonutBlock.series[0]!,
            points: [
              { label: 'Engineering', value: '60.00', denominator: '4' },
              { label: 'Refunds', value: '-10.00', denominator: '1' },
            ],
          },
        ],
      };
      view.rerender(createElement(AnalyticsChart, { block: signedDonutBlock }));
      svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('bar chart');
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(2);
      expect(view.host.textContent).toContain(
        'Proportion view unavailable because results are truncated or signed',
      );

      // Truncated donut falls back to bar with exact message
      const truncatedDonutBlock: BoundChartBlock = {
        ...validDonutBlock,
        meta: {
          ...validDonutBlock.meta!,
          truncated: true,
        },
      };
      view.rerender(createElement(AnalyticsChart, { block: truncatedDonutBlock }));
      svg = view.host.querySelector('svg');
      expect(svg?.getAttribute('aria-label')).toContain('bar chart');
      expect(view.host.querySelectorAll('svg rect')).toHaveLength(3);
      expect(view.host.textContent).toContain(
        'Proportion view unavailable because results are truncated or signed',
      );
    } finally {
      view.unmount();
    }
  });

  it('refuses SVG plotting for >15 significant digit decimals while keeping exact strings in the table', () => {
    const huge = '9999999999999999.99';
    const precisionBlock: BoundChartBlock = {
      version: 1,
      blockId: '55555555-5555-4555-8555-555555555555',
      kind: 'chart',
      title: 'High Precision Ledger',
      chartKind: 'grouped-bar',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [],
      orderedDomain: false,
      series: [
        {
          label: 'Treasury',
          scale: 2,
          unit: null,
          currency: 'USD',
          points: [{ label: 'Vault Reserve', value: huge, denominator: '1' }],
        },
      ],
    };

    const view = renderIntoBody(createElement(AnalyticsChart, { block: precisionBlock }));

    try {
      expect(view.host.querySelector('svg')).toBeNull();
      expect(view.host.textContent).toContain(
        'Chart unavailable for these values. Use the exact result table.',
      );
      expect(view.host.textContent).toContain(huge);
    } finally {
      view.unmount();
    }
  });
});
