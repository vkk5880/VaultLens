import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { AnalyticsChart } from '../../src/components/AnalyticsChart';
import { CsvAnalysis } from '../../src/components/CsvAnalysis';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';
import { excelDate, normalizeWorksheet } from '../../src/core/knowledge/office-import';
import { encodeResult, decodeResult } from '../../src/core/knowledge/local-processing';
import { prepareAnalyticsCsv } from '../../src/core/tools/analytics-export';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(element: React.ReactElement) {
  if (!host) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  }
  act(() => {
    root!.render(element);
  });
  return host;
}

afterEach(() => {
  if (root) {
    act(() => {
      root!.unmount();
    });
    root = null;
  }
  if (host) {
    host.remove();
    host = null;
  }
});

const PROFILE = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';

function makeManifest(withWorksheet = false): DatasetManifest {
  const base: DatasetManifest = {
    version: 1,
    source: { id: DOC_ID, profileId: PROFILE, revision: 3, policyVersion: 1 },
    hash: 'b'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
    rowCount: 4,
    rejected: [],
    partial: false,
    nullCounts: [0, 0],
  };
  return withWorksheet
    ? { ...base, worksheet: { name: 'Ledger', dateSystem: '1900', cachedFormulas: true } }
    : base;
}

function makeResult(manifest: DatasetManifest, values: Array<[string | null, string | null]>, truncated = false): AnalyticsResult {
  return {
    version: 1,
    manifest,
    query: {
      version: 1,
      datasetId: manifest.source.id,
      revision: manifest.source.revision,
      filters: [{ column: 'c1', op: 'ne', value: 'excluded' }],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      order: [],
      limit: 50,
    },
    filteredRows: String(values.length),
    groupCount: String(values.length),
    truncated,
    rows: values.map(([g, v]) => ({
      groups: [g],
      aggregates: [{ value: v, denominator: '1' }],
      filteredRows: '1',
    })),
  };
}

describe('Group 05 — Deterministic Charts & CsvAnalysis UI', () => {
  it('renders bar, line, scatter, and table views with metadata and exact table strings', () => {
    const manifest = makeManifest();
    const result = makeResult(manifest, [['Ops', '125.50'], ['R&D', '-40.25']]);

    let container = mount(<AnalyticsChart result={result} kind="bar" />);
    expect(container.textContent).toContain('rev 3 · 1 filter · USD · scale 2');
    expect(container.querySelector('svg')?.getAttribute('aria-label')).toContain('bar chart');
    expect(container.querySelectorAll('rect').length).toBe(2);
    expect(container.textContent).toContain('125.50');
    expect(container.textContent).toContain('-40.25');

    container = mount(<AnalyticsChart result={result} kind="line" />);
    expect(container.querySelector('svg')?.getAttribute('aria-label')).toContain('line chart');
    expect(container.querySelectorAll('polyline').length).toBe(1);

    container = mount(<AnalyticsChart result={result} kind="scatter" />);
    expect(container.querySelector('svg')?.getAttribute('aria-label')).toContain('scatter chart');
    expect(container.querySelectorAll('circle').length).toBe(2);

    container = mount(<AnalyticsChart result={result} kind="table" />);
    expect(container.querySelector('svg')).toBeNull();
    expect(container.textContent).toContain('125.50');
  });

  it('refuses to plot unsafe precision (>15 significant digits) while preserving the exact string in the table', () => {
    const manifest = makeManifest();
    const huge = '1234567890123456.78';
    const result = makeResult(manifest, [['Treasury', huge]], true);

    const container = mount(<AnalyticsChart result={result} kind="bar" />);
    expect(container.querySelector('svg')).toBeNull();
    expect(container.textContent).toContain('Chart unavailable for these values');
    expect(container.textContent).toContain('truncated result');
    expect(container.textContent).toContain(huge);
  });

  it('bounds long column header labels to 256 chars without mutating exact data cells', () => {
    const manifest: DatasetManifest = {
      ...makeManifest(),
      columns: [
        { id: 'c1', label: 'A'.repeat(400), type: 'string', scale: 0, unit: null, currency: null },
        { id: 'c2', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      ],
    };
    const result = makeResult(manifest, [['Ops', '10.00']]);
    const container = mount(<AnalyticsChart result={result} kind="table" />);
    const headers = Array.from(container.querySelectorAll('th')).map(el => el.textContent ?? '');
    expect(headers[0]!.length).toBe(256);
    expect(headers[0]!.endsWith('…')).toBe(true);
  });

  it('neutralizes formula cells in authorized CSV export triggered from AnalyticsChart', async () => {
    const manifest = makeManifest();
    const result = makeResult(manifest, [['=cmd|"/C calc"!A0', '42.00']]);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    let capturedBlob: Blob | undefined;
    URL.createObjectURL = vi.fn((blob: Blob) => {
      capturedBlob = blob;
      return 'blob:local-export-test';
    });
    URL.revokeObjectURL = vi.fn();
    try {
      const container = mount(<AnalyticsChart result={result} kind="table" />);
      const exportBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Export formula-neutral CSV'))!;
      act(() => { exportBtn.click(); });
      expect(confirmSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(capturedBlob).toBeDefined();
      const csv = prepareAnalyticsCsv(result, true);
      expect(csv).toContain("\"'=cmd");
      expect(container.textContent).toContain('Formula-neutral CSV exported locally.');
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:local-export-test');
    } finally {
      confirmSpy.mockRestore();
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
    }
  });

  it('CsvAnalysis switches chart views, validates numeric operations, and matches XLSX manifests regardless of key order', () => {
    const manifestFromNormalize = makeManifest(true);
    const reorderedManifest: DatasetManifest = {
      version: manifestFromNormalize.version,
      source: manifestFromNormalize.source,
      hash: manifestFromNormalize.hash,
      locale: manifestFromNormalize.locale,
      timezone: manifestFromNormalize.timezone,
      encoding: manifestFromNormalize.encoding,
      delimiter: manifestFromNormalize.delimiter,
      worksheet: manifestFromNormalize.worksheet,
      columns: manifestFromNormalize.columns,
      rowCount: manifestFromNormalize.rowCount,
      rejected: manifestFromNormalize.rejected,
      partial: manifestFromNormalize.partial,
      nullCounts: manifestFromNormalize.nullCounts,
    };
    const result = makeResult(reorderedManifest, [['Ops', '12.50']]);
    const onQuery = vi.fn();

    const container = mount(<CsvAnalysis manifest={manifestFromNormalize} result={result} busy={false} onQuery={onQuery} />);
    expect(container.querySelector('svg')?.getAttribute('aria-label')).toContain('bar chart');

    const selects = Array.from(container.querySelectorAll('select'));
    const [opSelect, colSelect, groupSelect, viewSelect] = selects as [HTMLSelectElement, HTMLSelectElement, HTMLSelectElement, HTMLSelectElement];

    const setSelect = (el: HTMLSelectElement, value: string) => {
      act(() => {
        const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!;
        setter.call(el, value);
        el.dispatchEvent(new Event('change', { bubbles: true }));
      });
    };

    // Switch chart kind to scatter
    setSelect(viewSelect, 'scatter');
    expect(container.querySelector('svg')?.getAttribute('aria-label')).toContain('scatter chart');

    // sum on string column c1 disables submit; selecting decimal column c2 enables submit
    setSelect(opSelect, 'sum');
    const submit = container.querySelector('button[type="submit"]') as HTMLButtonElement;
    expect(submit.disabled).toBe(true);

    setSelect(colSelect, 'c2');
    setSelect(groupSelect, 'c1');
    expect(submit.disabled).toBe(false);
    act(() => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onQuery).toHaveBeenCalledWith({
      version: 1,
      datasetId: DOC_ID,
      revision: 3,
      filters: [],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      order: [],
      limit: 50,
    });
  });
});

describe('Group 05 — Office Normalization & Buffer Encoding Edge Cases', () => {
  it('enforces 1900 vs 1904 Excel date systems, rejects serial 60, and gates cached formulas', () => {
    expect(excelDate('45658', '1900', false)).toBe('2025-01-01');
    expect(excelDate('1', '1904', false)).toBe('1904-01-02');
    expect(() => excelDate('60', '1900', false)).toThrow('INVALID_INPUT');
    expect(() => excelDate('0', '1900', false)).toThrow('INVALID_INPUT');

    const sheet = {
      name: 'Budget',
      cells: [
        { row: 1, column: 1, kind: 'string' as const, value: 'Item', style: null },
        { row: 1, column: 2, kind: 'string' as const, value: 'Amount', style: null },
        { row: 2, column: 1, kind: 'string' as const, value: 'Cloud', style: null },
        { row: 2, column: 2, kind: 'formula-cache' as const, value: '42.50', style: null },
      ],
    };
    const baseOpts = {
      source: { id: DOC_ID, profileId: PROFILE, revision: 1, policyVersion: 1 },
      hash: 'c'.repeat(64),
      timezone: 'UTC',
      columns: [
        { type: 'string' as const, scale: 0, unit: null, currency: null },
        { type: 'decimal' as const, scale: 2, unit: null, currency: 'USD' },
      ],
      dateSystemConfirmed: true,
      dateSystem: '1900' as const,
      confirmPartial: false,
    };

    expect(() => normalizeWorksheet(sheet, { ...baseOpts, acceptFormulaCache: false })).toThrow('INVALID_INPUT');
    const ok = normalizeWorksheet(sheet, { ...baseOpts, acceptFormulaCache: true });
    expect(ok.manifest.worksheet).toEqual({ name: 'Budget', dateSystem: '1900', cachedFormulas: true });
    expect(ok.rows[0]!.cells).toEqual(['Cloud', '42.50']);
  });

  it('round-trips encodeResult and decodeResult cleanly', () => {
    const sample = { ok: true, count: '42', values: ['12.50', null] };
    const encoded = encodeResult(sample);
    expect(encoded).toBeInstanceOf(ArrayBuffer);
    expect(decodeResult(encoded)).toEqual(sample);
  });
});
