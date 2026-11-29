// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsChart } from '../../src/components/AnalyticsChart';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

function makeManifest(partial = false): DatasetManifest {
  return {
    version: 1,
    source: { id: DOC_ID, profileId: PROFILE_ID, revision: 3, policyVersion: 1 },
    hash: 'b'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
    rowCount: 10,
    rejected: partial ? [5] : [],
    partial,
    nullCounts: [0, 1],
  };
}

function makeResult(
  values: Array<[string | null, string | null]>,
  opts: { truncated?: boolean; partial?: boolean } = {},
): AnalyticsResult {
  const manifest = makeManifest(opts.partial ?? false);
  return {
    version: 1,
    manifest,
    query: {
      version: 1,
      datasetId: DOC_ID,
      revision: 3,
      filters: [{ column: 'c1', op: 'ne', value: 'excluded' }],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      order: [],
      limit: 50,
    },
    filteredRows: String(values.length),
    groupCount: String(values.length),
    truncated: opts.truncated ?? false,
    rows: values.map(([groupVal, aggVal]) => ({
      groups: [groupVal],
      aggregates: [{ value: aggVal, denominator: '1' }],
      filteredRows: '1',
    })),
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

describe('UI-11.03 deterministic chart and results', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('preserves exact decimal strings across bar, line, scatter, and table views with tabular numeric alignment and distinct null styling', () => {
    const result = makeResult(
      [
        ['Ops', '125.50'],
        ['R&D', '-40.25'],
        ['Unassigned', null],
      ],
      { partial: true },
    );

    const view = renderIntoBody(
      createElement(AnalyticsChart, { result, kind: 'bar' }),
    );

    try {
      for (const kind of ['bar', 'line', 'scatter', 'table'] as const) {
        view.rerender(createElement(AnalyticsChart, { result, kind }));
        expect(view.host.textContent).toContain('Exact Computed');
        expect(view.host.textContent).toContain('partial import');
        expect(view.host.textContent).toContain('125.50');
        expect(view.host.textContent).toContain('-40.25');

        const numericCells = Array.from(
          view.host.querySelectorAll('tbody tr td:nth-child(2)'),
        );
        expect(numericCells.length).toBe(3);
        for (const cell of numericCells) {
          expect(cell.className).toContain('vl-tabular');
        }
        expect(numericCells[2]?.textContent).toBe('—');
        expect(
          numericCells[2]?.querySelector('.vl-analytics-cell--null'),
        ).not.toBeNull();
      }
    } finally {
      view.unmount();
    }
  });

  it('suppresses SVG chart for >15 significant digits while preserving exact table strings and truncated badge', () => {
    const huge = '1234567890123456.78';
    const result = makeResult([['Treasury', huge]], { truncated: true });
    const view = renderIntoBody(
      createElement(AnalyticsChart, { result, kind: 'line' }),
    );

    try {
      expect(view.host.querySelector('svg')).toBeNull();
      expect(view.host.textContent).toContain(
        'Chart unavailable for these values. Use the exact result table.',
      );
      expect(view.host.textContent).toContain('truncated result');
      expect(view.host.textContent).toContain(huge);
    } finally {
      view.unmount();
    }
  });

  it('renders CSV export unavailable with zero Blob URLs or downloads when no host callback exists', () => {
    const result = makeResult([['Ops', '10.00']]);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const originalCreateObjectUrl = URL.createObjectURL;
    const createSpy = vi.fn(() => 'blob:should-not-happen');
    URL.createObjectURL = createSpy;

    const view = renderIntoBody(
      createElement(AnalyticsChart, { result, kind: 'table' }),
    );

    try {
      const exportBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.includes('Export formula-neutral CSV'),
      ) as HTMLButtonElement;
      expect(exportBtn.disabled).toBe(true);
      act(() => {
        exportBtn.click();
      });

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(createSpy).not.toHaveBeenCalled();
      expect(clickSpy).not.toHaveBeenCalled();
      expect(view.host.textContent).toContain('CSV export unavailable');
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      view.unmount();
    }
  });

  it('invokes authorized onExport callback once and never claims success when cancelled or denied', async () => {
    const result = makeResult([['Ops', '10.00']]);
    const onExport = vi.fn(async () => 'cancelled' as const);
    const view = renderIntoBody(
      createElement(AnalyticsChart, { result, kind: 'table', onExport }),
    );

    try {
      const exportBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.includes('Export formula-neutral CSV'),
      ) as HTMLButtonElement;
      expect(exportBtn.disabled).toBe(false);
      await act(async () => {
        exportBtn.click();
        await Promise.resolve();
      });
      expect(onExport).toHaveBeenCalledTimes(1);
      expect(view.host.textContent).not.toContain('Formula-neutral CSV exported locally.');
      expect(view.host.textContent).toContain('CSV export cancelled');
    } finally {
      view.unmount();
    }
  });
});
