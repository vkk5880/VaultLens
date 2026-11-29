// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CsvAnalysis } from '../../src/components/CsvAnalysis';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const PROFILE_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

function makeManifest(overrides: Partial<DatasetManifest> = {}): DatasetManifest {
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
    rowCount: 25,
    rejected: [],
    partial: false,
    nullCounts: [0, 0],
    ...overrides,
  };
}

function makeResult(manifest: DatasetManifest, value = '420.50'): AnalyticsResult {
  return {
    version: 1,
    manifest,
    query: {
      version: 1,
      datasetId: manifest.source.id,
      revision: manifest.source.revision,
      filters: [],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      order: [],
      limit: 50,
    },
    filteredRows: '25',
    groupCount: '1',
    truncated: false,
    rows: [{ groups: ['Ops'], aggregates: [{ value, denominator: '25' }], filteredRows: '25' }],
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

function setSelect(el: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set;
  act(() => {
    setter?.call(el, value);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

describe('UI-11.02 deterministic calculation builder', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('maps human-readable operation and view labels to exact canonical AnalyticsQuery values and preserves 4-select order', () => {
    const manifest = makeManifest({ partial: true, rejected: [2, 8] });
    const onQuery = vi.fn();
    const view = renderIntoBody(
      createElement(CsvAnalysis, { manifest, busy: false, onQuery }),
    );

    try {
      expect(view.host.textContent).toContain('25 typed rows');
      expect(view.host.textContent).toContain('2 rejected');

      const selects = Array.from(view.host.querySelectorAll('select'));
      expect(selects.length).toBe(4);
      const [opSelect, colSelect, groupSelect, viewSelect] = selects as [
        HTMLSelectElement,
        HTMLSelectElement,
        HTMLSelectElement,
        HTMLSelectElement,
      ];

      expect(Array.from(opSelect.options).map(o => [o.value, o.textContent])).toEqual([
        ['countRows', 'Count rows'],
        ['countNonNull', 'Count non-null values'],
        ['sum', 'Sum'],
        ['avg', 'Average'],
        ['min', 'Minimum'],
        ['max', 'Maximum'],
      ]);

      expect(Array.from(viewSelect.options).map(o => [o.value, o.textContent])).toEqual([
        ['bar', 'Bar chart'],
        ['line', 'Line chart'],
        ['scatter', 'Scatter plot'],
        ['table', 'Exact table'],
      ]);

      expect(Array.from(colSelect.options).map(o => o.textContent)).toEqual([
        'Department (string)',
        'Spend (decimal · USD)',
      ]);

      setSelect(opSelect, 'avg');
      setSelect(colSelect, 'c2');
      setSelect(groupSelect, 'c1');
      setSelect(viewSelect, 'table');

      act(() => {
        view.host
          .querySelector('form')!
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });

      expect(onQuery).toHaveBeenCalledWith({
        version: 1,
        datasetId: DOC_ID,
        revision: 3,
        filters: [],
        groups: ['c1'],
        aggregates: [{ op: 'avg', column: 'c2' }],
        order: [],
        limit: 50,
      });
    } finally {
      view.unmount();
    }
  });

  it('disables Calculate locally and displays inline guidance when sum/avg is paired with a non-numeric column', () => {
    const manifest = makeManifest();
    const onQuery = vi.fn();
    const view = renderIntoBody(
      createElement(CsvAnalysis, { manifest, busy: false, onQuery }),
    );

    try {
      const [opSelect, colSelect] = Array.from(
        view.host.querySelectorAll('select'),
      ) as [HTMLSelectElement, HTMLSelectElement];
      const submitBtn = view.host.querySelector(
        'button[type="submit"]',
      ) as HTMLButtonElement;

      setSelect(opSelect, 'sum');
      expect(submitBtn.disabled).toBe(true);
      expect(view.host.textContent).toContain(
        'Sum and Average require an integer or decimal column.',
      );

      setSelect(opSelect, 'avg');
      expect(submitBtn.disabled).toBe(true);

      setSelect(colSelect, 'c2');
      expect(submitBtn.disabled).toBe(false);
      expect(view.host.textContent).not.toContain(
        'Sum and Average require an integer or decimal column.',
      );
    } finally {
      view.unmount();
    }
  });

  it('hides stale result when manifest mismatches and preserves result when manifest keys are reordered', () => {
    const manifest = makeManifest();
    const staleManifest = makeManifest({
      source: { id: DOC_ID, profileId: PROFILE_ID, revision: 99, policyVersion: 1 },
    });
    const staleResult = makeResult(staleManifest, '999.99');

    const view = renderIntoBody(
      createElement(CsvAnalysis, {
        manifest,
        result: staleResult,
        busy: false,
        onQuery: vi.fn(),
      }),
    );

    try {
      expect(view.host.textContent).not.toContain('999.99');

      const reorderedManifest: DatasetManifest = {
        version: manifest.version,
        source: manifest.source,
        hash: manifest.hash,
        locale: manifest.locale,
        timezone: manifest.timezone,
        encoding: manifest.encoding,
        delimiter: manifest.delimiter,
        columns: manifest.columns,
        rowCount: manifest.rowCount,
        rejected: manifest.rejected,
        partial: manifest.partial,
        nullCounts: manifest.nullCounts,
      };
      const matchingResult = makeResult(reorderedManifest, '420.50');
      view.rerender(
        createElement(CsvAnalysis, {
          manifest,
          result: matchingResult,
          busy: false,
          onQuery: vi.fn(),
        }),
      );

      expect(view.host.textContent).toContain('420.50');
    } finally {
      view.unmount();
    }
  });
});
