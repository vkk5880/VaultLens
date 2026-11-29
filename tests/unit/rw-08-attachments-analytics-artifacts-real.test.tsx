// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsChart } from '../../src/components/AnalyticsChart';
import { AttachmentPicker } from '../../src/components/AttachmentPicker';
import { ResponseDiagram } from '../../src/components/ResponseDiagram';
import { ResponseTable } from '../../src/components/ResponseTable';
import { SpreadsheetResult } from '../../src/components/SpreadsheetResult';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';
import {
  AnalyticsResultHandoff,
  createWorkspaceAnalyticsDelegate,
} from '../../src/core/tools/analytics-agent-adapter';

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

function makeManifest(): DatasetManifest {
  return {
    version: 1,
    source: {
      id: DOC_ID,
      profileId: PROFILE,
      revision: 3,
      policyVersion: 1,
    },
    hash: 'a'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    rowCount: 30,
    rejected: [],
    partial: false,
    nullCounts: [0, 0],
    columns: [
      { id: 'c1', label: 'Category', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Total Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
  };
}

function makeAnalyticsResult(rows: AnalyticsResult['rows'], filteredRows = 3): AnalyticsResult {
  const manifest = makeManifest();
  return {
    version: 1,
    manifest,
    query: {
      version: 1,
      datasetId: DOC_ID,
      revision: 3,
      filters: [],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      order: [],
      limit: 50,
    },
    filteredRows: String(filteredRows),
    groupCount: String(rows.length),
    truncated: false,
    rows,
  };
}

describe('rw-08 real-life UX and analytics bug fixes', () => {
  it('AttachmentPicker accepts valid PNG files with empty browser MIME type', () => {
    const onSelect = vi.fn();
    const el = mount(
      createElement(AttachmentPicker, {
        disabled: false,
        onSelect,
      }),
    );

    const input = el.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    const emptyMimePng = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'receipt.png', {
      type: '',
    });

    Object.defineProperty(input, 'files', {
      value: [emptyMimePng],
      configurable: true,
    });
    act(() => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith(emptyMimePng, 'image/png');
  });

  it('AnalyticsChart appends actionable exportDeniedHint on denied export and resets readout on new result', async () => {
    const firstResult = makeAnalyticsResult([
      {
        groups: ['Travel'],
        aggregates: [{ value: '100.00', denominator: '1' }],
        filteredRows: '1',
      },
      {
        groups: ['Meals'],
        aggregates: [{ value: '50.00', denominator: '2' }],
        filteredRows: '2',
      },
    ]);
    const onExport = vi.fn(async () => 'denied' as const);

    const el = mount(
      createElement(AnalyticsChart, {
        result: firstResult,
        kind: 'bar',
        onExport,
        exportDeniedHint: "Device Only is active; authorize an online session and set the record's Allowed transfer to APPROVED_CLOUD to permit CSV export.",
      }),
    );

    const svg = el.querySelector('svg')!;
    const rects = svg.querySelectorAll('rect');
    expect(rects.length).toBe(2);
    act(() => {
      svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    act(() => {
      svg.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(el.querySelector('[data-chart-callout="true"]')?.textContent).toContain('Meals');

    const exportBtn = Array.from(el.querySelectorAll('button')).find(b =>
      b.textContent?.includes('Export formula-neutral CSV'),
    )!;
    await act(async () => {
      exportBtn.click();
    });

    const status = el.querySelector('.vl-analytics-status');
    expect(status?.textContent).toContain('CSV export denied by privacy policy or stale source.');
    expect(status?.textContent).toContain('Device Only is active');

    // Update result with new row count on the same dataset id & revision: active callout must reset
    const secondResult = makeAnalyticsResult(
      [
        {
          groups: ['Supplies'],
          aggregates: [{ value: '75.00', denominator: '1' }],
          filteredRows: '1',
        },
      ],
      1,
    );
    mount(
      createElement(AnalyticsChart, {
        result: secondResult,
        kind: 'bar',
        onExport,
      }),
    );
    expect(el.querySelector('[data-chart-callout="true"]')).toBeNull();
  });

  it('SpreadsheetResult supports Ctrl+C keyboard TSV copy on selected cells', () => {
    const result = makeAnalyticsResult([
      {
        groups: ['Travel'],
        aggregates: [{ value: '100.00', denominator: '1' }],
        filteredRows: '1',
      },
      {
        groups: ['Meals'],
        aggregates: [{ value: '50.00', denominator: '2' }],
        filteredRows: '2',
      },
    ]);
    const onCopySelection = vi.fn();

    const el = mount(
      createElement(SpreadsheetResult, {
        result,
        onCopySelection,
      }),
    );

    const firstCell = el.querySelector('tbody tr td[tabindex]') as HTMLTableCellElement;
    expect(firstCell).not.toBeNull();
    act(() => {
      firstCell.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    });

    act(() => {
      firstCell.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }),
      );
    });

    expect(onCopySelection).toHaveBeenCalledTimes(1);
    expect(onCopySelection.mock.calls[0]?.[0]).toMatchObject({
      selectedCount: 1,
      tsv: 'Travel',
    });
  });

  it('ResponseTable resets page and filter when filteredRows changes on same dataset revision', () => {
    const makeRows = (count: number): AnalyticsResult['rows'] =>
      Array.from({ length: count }, (_, idx) => ({
        groups: [`Row ${idx + 1}`],
        aggregates: [{ value: `${idx + 1}.00`, denominator: '1' }],
        filteredRows: '1',
      }));

    const resultA = makeAnalyticsResult(makeRows(30), 30);
    const el = mount(
      createElement(ResponseTable, {
        result: resultA,
        mode: 'workspace',
      }),
    );

    const nextPageBtn = Array.from(el.querySelectorAll('button')).find(b =>
      b.textContent?.includes('Next'),
    )!;
    act(() => {
      nextPageBtn.click();
    });
    expect(el.textContent).toContain('Page 2 of 2');

    const resultB = makeAnalyticsResult(makeRows(30), 12);
    mount(
      createElement(ResponseTable, {
        result: resultB,
        mode: 'workspace',
      }),
    );
    expect(el.textContent).toContain('Page 1 of 2');
  });

  it('ResponseDiagram renders zoom scaling cleanly and preserves controls', () => {
    const el = mount(
      createElement(ResponseDiagram, {
        block: {
          version: 1,
          blockId: '44444444-4444-4444-8444-444444444444',
          kind: 'diagram',
          title: 'Local pipeline',
          archetype: 'flowchart',
          source: 'flowchart LR\n  A[Upload] --> B[Analyze]',
          observed: 'ON_DEVICE',
          grounding: 'illustrative',
          sources: [],
        },
        mode: 'workspace',
      }),
    );

    const zoomInBtn = Array.from(el.querySelectorAll('button')).find(b =>
      b.textContent?.includes('Zoom in'),
    );
    expect(zoomInBtn).toBeTruthy();
    act(() => {
      zoomInBtn!.click();
    });
    const svg = el.querySelector('svg');
    expect(svg).not.toBeNull();
  });

  it('createWorkspaceAnalyticsDelegate resolves human column labels and rejects non-numeric sums', async () => {
    const manifest = makeManifest();
    const queryDataset = vi.fn(async (_ctx, _m, query) =>
      ({
        version: 1,
        manifest,
        query,
        filteredRows: '3',
        groupCount: '1',
        truncated: false,
        rows: [
          {
            groups: ['Travel'],
            aggregates: [{ value: '100.00', denominator: '1' }],
            filteredRows: '1',
          },
        ],
      }) satisfies AnalyticsResult,
    );
    const hostMock = {
      available: () => true,
      current: async () => true,
      loadManifest: async () => manifest,
      queryDataset,
    };
    const delegate = createWorkspaceAnalyticsDelegate(hostMock, new AnalyticsResultHandoff());
    const controller = new AbortController();
    const ctx: Parameters<typeof delegate.run>[0] = {
      profileId: PROFILE,
      operationId: '33333333-3333-4333-8333-333333333333',
      policyEpoch: 1,
      configVersion: 1,
      capabilityVersion: 1,
      purpose: 'infer',
      deadline: Date.now() + 30_000,
      signal: controller.signal,
    };

    const summary = (await delegate.run(
      ctx,
      {
        handle: '55555555-5555-4555-8555-555555555555',
        operation: 'sum',
        column: 'Total Spend',
        groupBy: 'Category',
        filters: [],
      },
      manifest.source,
      controller.signal,
    )) as { rows: unknown[] };

    expect(summary.rows).toHaveLength(1);
    expect(queryDataset).toHaveBeenCalledWith(
      ctx,
      manifest,
      expect.objectContaining({
        groups: ['c1'],
        aggregates: [{ op: 'sum', column: 'c2' }],
      }),
    );

    await expect(
      delegate.run(
        ctx,
        {
          handle: '66666666-6666-4666-8666-666666666666',
          operation: 'sum',
          column: 'Category',
          filters: [],
        },
        manifest.source,
        controller.signal,
      ),
    ).rejects.toThrow('INVALID_INPUT');
  });
});
