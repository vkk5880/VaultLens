import 'fake-indexeddb/auto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { AnalyticsChart } from '../../src/components/AnalyticsChart';
import type { AnalyticsExportOutcome } from '../../src/components/AnalyticsChart';
import { CsvAnalysis } from '../../src/components/CsvAnalysis';
import { CsvAttachmentPanel } from '../../src/components/CsvAttachmentPanel';
import type { DatasetManifest, DatasetPreview } from '../../src/core/knowledge/dataset';
import { prepareDataset } from '../../src/core/knowledge/dataset';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';
import { buildResult } from '../../src/core/tools/analytics-result';
import { analyticsQuerySchema } from '../../src/core/tools/analytics-query';
import { parseCsv } from '../../src/core/tools/csv-parser';
import { excelDate, normalizeWorksheet } from '../../src/core/knowledge/office-import';
import { encodeResult, decodeResult, localBinaryCodec, unpackLocal } from '../../src/core/knowledge/local-processing';
import { serveWorker } from '../../src/core/contracts/worker-codec';
import { prepareAnalyticsCsv } from '../../src/core/tools/analytics-export';
import { LocalWorkspace, createWorkspaceRelease } from '../../src/core/knowledge/local-workspace';
import type { AttachmentFeature } from '../../src/core/knowledge/attachment-workspace';
import { KnowledgeDb } from '../../src/core/storage/db';
import { z } from 'zod';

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

  it('blocks unauthorized CSV export from AnalyticsChart and preserves formula neutralization in prepareAnalyticsCsv', () => {
    const manifest = makeManifest();
    const result = makeResult(manifest, [['=cmd|"/C calc"!A0', '42.00']]);
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const originalCreateObjectUrl = URL.createObjectURL;
    const createSpy = vi.fn(() => 'blob:should-not-happen');
    URL.createObjectURL = createSpy;
    try {
      const container = mount(<AnalyticsChart result={result} kind="table" />);
      const exportBtn = Array.from(container.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Export formula-neutral CSV'),
      ) as HTMLButtonElement | undefined;
      expect(exportBtn).toBeDefined();
      expect(exportBtn!.disabled).toBe(true);
      act(() => {
        exportBtn!.click();
      });
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(createSpy).not.toHaveBeenCalled();
      expect(clickSpy).not.toHaveBeenCalled();
      expect(container.textContent).toContain('CSV export unavailable');

      const csv = prepareAnalyticsCsv(result, true);
      expect(csv).toContain("\"'=cmd");
    } finally {
      confirmSpy.mockRestore();
      clickSpy.mockRestore();
      URL.createObjectURL = originalCreateObjectUrl;
    }
  });

  it('connects authorized host export callback with single-flight guard and refuses success on denial or cancellation', async () => {
    const manifest = makeManifest();
    const result = makeResult(manifest, [['Ops', '42.00']]);
    const originalCreateObjectUrl = URL.createObjectURL;
    const createSpy = vi.fn(() => 'blob:should-not-happen-in-ui');
    URL.createObjectURL = createSpy;

    try {
      // 1. Denied/cancelled host outcomes never claim success and never create UI Blob URLs
      const deniedExport = vi.fn<
        (res: AnalyticsResult, signal: AbortSignal) => Promise<AnalyticsExportOutcome>
      >(async () => 'denied');
      const cancelledExport = vi.fn<
        (res: AnalyticsResult, signal: AbortSignal) => Promise<AnalyticsExportOutcome>
      >(async () => 'cancelled');

      let container = mount(
        <AnalyticsChart result={result} kind="table" onExport={deniedExport} />,
      );
      const exportBtn = () =>
        Array.from(container.querySelectorAll('button')).find(b =>
          b.textContent?.includes('Export formula-neutral CSV'),
        ) as HTMLButtonElement;

      expect(exportBtn().disabled).toBe(false);
      await act(async () => {
        exportBtn().click();
        await Promise.resolve();
      });
      expect(deniedExport).toHaveBeenCalledTimes(1);
      expect(createSpy).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain('Formula-neutral CSV exported locally.');
      expect(container.textContent).toContain('CSV export denied');

      container = mount(
        <AnalyticsChart result={result} kind="table" onExport={cancelledExport} />,
      );
      await act(async () => {
        exportBtn().click();
        await Promise.resolve();
      });
      expect(cancelledExport).toHaveBeenCalledTimes(1);
      expect(container.textContent).not.toContain('Formula-neutral CSV exported locally.');
      expect(container.textContent).toContain('CSV export cancelled');

      // 2. Single-flight approved invocation calls host callback once and reports success only after completion
      let resolveExport!: (outcome: AnalyticsExportOutcome) => void;
      const pendingExport = vi.fn<
        (res: AnalyticsResult, signal: AbortSignal) => Promise<AnalyticsExportOutcome>
      >(
        () =>
          new Promise<AnalyticsExportOutcome>(resolve => {
            resolveExport = resolve;
          }),
      );
      container = mount(
        <AnalyticsChart result={result} kind="table" onExport={pendingExport} />,
      );
      act(() => {
        exportBtn().click();
        exportBtn().click();
      });
      expect(pendingExport).toHaveBeenCalledTimes(1);
      expect(exportBtn().disabled).toBe(true);
      expect(container.textContent).not.toContain('Formula-neutral CSV exported locally.');

      await act(async () => {
        resolveExport('applied');
        await Promise.resolve();
      });
      expect(exportBtn().disabled).toBe(false);
      expect(container.textContent).toContain('Formula-neutral CSV exported locally.');

      // 3. CsvAnalysis without onExport (e.g. WorkbookDatasetPanel) keeps export disabled
      container = mount(
        <CsvAnalysis
          manifest={manifest}
          result={result}
          busy={false}
          onQuery={() => {}}
        />,
      );
      expect(exportBtn().disabled).toBe(true);
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
    }
  });

  it('wires CsvAttachmentPanel authorized export through exact CSV review dialog and rejects stale results', async () => {
    const manifest = makeManifest();
    const result = makeResult(manifest, [['=cmd|"/C calc"!A0', '42.00']]);
    const staleResult = makeResult(makeManifest(), [['Ops', '10.00']]);
    const csvPreview = prepareAnalyticsCsv(result, true);
    const exportAttachmentCsv = vi.fn(
      async (
        target: AnalyticsResult,
        approve: (review: {
          filename: string;
          csv: string;
          bytes: number;
          source: DatasetManifest['source'];
        }) => Promise<boolean> | boolean,
      ) => {
        if (target !== result) {
          return { status: 'denied' as const, potentiallySent: false };
        }
        const ok = await approve({
          filename: 'analytics-rev-3.csv',
          csv: csvPreview,
          bytes: new TextEncoder().encode(csvPreview).length,
          source: manifest.source,
        });
        return ok
          ? { status: 'applied' as const, potentiallySent: true }
          : { status: 'cancelled' as const, potentiallySent: false };
      },
    );
    const fakeWorkspace = {
      attachmentAvailable: (f: string) => f === 'analytics',
      attachmentPlannerAvailable: false,
      loadAttachmentDataset: vi.fn(async () => manifest),
      queryAttachmentCsv: vi.fn(async () => result),
      exportAttachmentCsv,
    } as unknown as LocalWorkspace;

    const container = mount(
      <CsvAttachmentPanel workspace={fakeWorkspace} id={DOC_ID} revision={3} />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    // Run a local calculation to populate result
    const calcBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent?.includes('Calculate locally'),
    ) as HTMLButtonElement;
    await act(async () => {
      calcBtn.click();
      await Promise.resolve();
    });

    const exportBtn = Array.from(container.querySelectorAll('button')).find(b =>
      b.textContent?.includes('Export formula-neutral CSV'),
    ) as HTMLButtonElement;
    expect(exportBtn.disabled).toBe(false);

    // Clicking export opens exact review dialog (renders in portal on document.body)
    await act(async () => {
      exportBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('analytics-rev-3.csv');
    expect(dialog?.textContent).toContain("\"'=cmd");

    // Confirming export inside dialog completes single host invocation
    const confirmDialogBtn = Array.from(
      dialog!.querySelectorAll('button'),
    ).find(b => b.textContent?.includes('Export reviewed CSV')) as HTMLButtonElement;
    await act(async () => {
      confirmDialogBtn.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(exportAttachmentCsv).toHaveBeenCalledTimes(1);
    expect(exportAttachmentCsv.mock.calls[0]?.[0]).toBe(result);
    expect(container.textContent).toContain('Formula-neutral CSV exported locally.');
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    // Stale result passed directly is rejected by host
    const staleOutcome = await fakeWorkspace.exportAttachmentCsv(
      staleResult,
      () => true,
      new AbortController().signal,
    );
    expect(staleOutcome).toEqual({ status: 'denied', potentiallySent: false });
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

describe('FIX-05 — Host-Authorized Analytics CSV Export Integration', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await KnowledgeDb.delete('vaultlens-knowledge');
  });

  it('denies STRICT_READY and NEVER exports, and executes one authorized Blob export under ONLINE_ALLOWED + APPROVED_CLOUD', async () => {
    await KnowledgeDb.delete('vaultlens-knowledge');
    const locks = {
      request: (
        _name: string,
        second: unknown,
        third?: (lock: unknown) => Promise<unknown>,
      ) =>
        typeof second === 'function'
          ? (second as (lock: unknown) => Promise<unknown>)({})
          : third!({}),
    };
    const swController = {
      postMessage(msg: { type: string; epoch?: number }, transfer: unknown[]) {
        const port = transfer[0] as MessagePort;
        if (msg.type === 'SHELL_STATUS') {
          port.postMessage({
            ready: true,
            buildId: 'd'.repeat(64),
            schema: { min: 1, max: 3 },
          });
        } else if (msg.type === 'SHELL_BARRIER') {
          port.postMessage({ epoch: msg.epoch, allContextsClosed: true });
        }
      },
    };
    const serviceWorker = { controller: swController };
    const baseNav = globalThis.navigator;
    vi.stubGlobal(
      'navigator',
      new Proxy(baseNav, {
        get(target, prop) {
          if (prop === 'locks') return locks;
          if (prop === 'serviceWorker') return serviceWorker;
          const value = Reflect.get(target, prop, target);
          return typeof value === 'function' ? value.bind(target) : value;
        },
        has(target, prop) {
          return (
            prop === 'locks' ||
            prop === 'serviceWorker' ||
            Reflect.has(target, prop)
          );
        },
      }),
    );
    vi.spyOn(performance, 'getEntriesByType').mockImplementation(type =>
      type === 'navigation'
        ? ([{ workerStart: 1 }] as unknown as PerformanceEntryList)
        : [],
    );

    class FakeWorker {
      private readonly hostListeners = new Set<
        (event: MessageEvent<unknown>) => void
      >();
      private readonly workerListeners = new Set<
        (event: MessageEvent<unknown>) => void
      >();
      private terminated = false;
      constructor(url: URL) {
        const target = String(url);
        const endpoint = {
          addEventListener: (
            _type: 'message',
            listener: (event: MessageEvent<unknown>) => void,
          ) => {
            this.workerListeners.add(listener);
          },
          removeEventListener: (
            _type: 'message',
            listener: (event: MessageEvent<unknown>) => void,
          ) => {
            this.workerListeners.delete(listener);
          },
          postMessage: (value: unknown) => {
            if (this.terminated) return;
            queueMicrotask(() => {
              if (this.terminated) return;
              for (const listener of this.hostListeners) {
                listener({
                  data: value,
                  ports: [],
                } as unknown as MessageEvent<unknown>);
              }
            });
          },
        };
        serveWorker(endpoint, localBinaryCodec, async packet => {
          const { metadata, bytes } = unpackLocal(packet);
          if (target.includes('csv.worker')) {
            const schema = z
              .object({
                source: z.unknown(),
                hash: z.string(),
                timezone: z.string(),
                delimiter: z.enum([',', ';', '\t']),
                columns: z.array(z.any()),
                confirmPartial: z.boolean(),
              })
              .strict();
            const input = schema.parse(metadata);
            const csv = parseCsv([bytes], input.delimiter, input.confirmPartial);
            return encodeResult(
              prepareDataset(csv, {
                ...input,
                source: input.source ?? null,
              }),
            );
          }
          if (target.includes('analytics.worker')) {
            const query = analyticsQuerySchema.parse(metadata);
            const dataset = JSON.parse(
              new TextDecoder('utf-8', { fatal: true }).decode(bytes),
            ) as DatasetPreview;
            return encodeResult(
              buildResult(
                dataset.manifest,
                query,
                [{ a1: '42.00', a1_count: '1', filtered_count: '1' }],
                '1',
                '1',
              ),
            );
          }
          throw new Error('UNSUPPORTED_WORKER');
        });
      }
      addEventListener(
        type: string,
        listener: (event: MessageEvent<unknown>) => void,
      ) {
        if (type === 'message') this.hostListeners.add(listener);
      }
      removeEventListener(
        type: string,
        listener: (event: MessageEvent<unknown>) => void,
      ) {
        if (type === 'message') this.hostListeners.delete(listener);
      }
      postMessage(value: unknown) {
        if (this.terminated) return;
        queueMicrotask(() => {
          if (this.terminated) return;
          for (const listener of this.workerListeners) {
            listener({
              data: value,
              ports: [],
            } as unknown as MessageEvent<unknown>);
          }
        });
      }
      terminate() {
        this.terminated = true;
        this.hostListeners.clear();
        this.workerListeners.clear();
      }
    }
    vi.stubGlobal('Worker', FakeWorker);

    const baseRelease = createWorkspaceRelease({});
    const workspace = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      () => undefined,
      () => false,
      () => true,
      {
        ...baseRelease,
        backupCurrent: () => true,
        transportCurrent: () => true,
        teardownCurrent: () => true,
        target: { ...baseRelease.target, current: () => true },
        attachments: {
          current: (feature: AttachmentFeature) =>
            feature === 'original' || feature === 'analytics',
        },
      },
    );

    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});
    const originalCreateObjectUrl = URL.createObjectURL;
    const originalRevokeObjectUrl = URL.revokeObjectURL;
    const createSpy = vi.fn(() => 'blob:authorized-csv-export');
    const revokeSpy = vi.fn();
    URL.createObjectURL = createSpy;
    URL.revokeObjectURL = revokeSpy;

    try {
      const signal = new AbortController().signal;
      const captured = await workspace.capture({
        kind: 'document',
        title: 'Ledger',
        tags: [],
        fields: { text: 'raw', attachmentIds: [] },
      });
      const csvText = 'dept,amount\nOps,42.00\n';
      const csvFile = new File([csvText], 'ledger.csv', { type: 'text/csv' });
      Object.defineProperty(csvFile, 'arrayBuffer', {
        value: async () => new TextEncoder().encode(csvText).buffer,
      });
      const attached = await workspace.attachOriginal(
        captured.receipt.id,
        captured.receipt.revision,
        csvFile,
        signal,
      );
      const preview = await workspace.previewAttachmentCsv(
        captured.receipt.id,
        attached.revision,
        {
          delimiter: ',',
          timezone: 'UTC',
          confirmPartial: false,
          columns: [
            { type: 'string', scale: 0, unit: null, currency: null },
            { type: 'decimal', scale: 2, unit: null, currency: 'USD' },
          ],
        },
        signal,
      );
      const manifestNever = await workspace.confirmAttachmentCsv(
        preview,
        false,
        signal,
      );
      const queryNever = {
        version: 1 as const,
        datasetId: manifestNever.source.id,
        revision: manifestNever.source.revision,
        filters: [],
        groups: [],
        aggregates: [{ op: 'sum' as const, column: 'c2' }],
        order: [],
        limit: 50,
      };
      const resultNever = await workspace.queryAttachmentCsv(
        manifestNever,
        queryNever,
        signal,
      );

      // 1. STRICT_READY denies even with approve => true
      expect(workspace.strictState).not.toBe('ONLINE_ALLOWED');
      expect(
        await workspace.exportAttachmentCsv(resultNever, () => true, signal),
      ).toEqual({ status: 'denied', potentiallySent: false });
      expect(createSpy).not.toHaveBeenCalled();

      // 2. ONLINE_ALLOWED + NEVER still denies
      await workspace.beginBackupSession(true);
      expect(workspace.strictState).toBe('ONLINE_ALLOWED');
      expect(
        await workspace.exportAttachmentCsv(resultNever, () => true, signal),
      ).toEqual({ status: 'denied', potentiallySent: false });
      expect(createSpy).not.toHaveBeenCalled();

      // 3. Re-query on APPROVED_CLOUD record, cancel review -> 0 effects, then approve -> 1 effect
      await workspace.endBackupSession();
      const cap2 = await workspace.capture({
        kind: 'document',
        title: 'Public Ledger',
        tags: [],
        fields: { text: 'raw', attachmentIds: [] },
      });
      const att2 = await workspace.attachOriginal(
        cap2.receipt.id,
        cap2.receipt.revision,
        csvFile,
        signal,
      );
      const pol2 = await workspace.changePolicy(
        cap2.receipt.id,
        att2.revision,
        1,
        { egress: 'APPROVED_CLOUD', sync: 'NEVER' },
        { confirmed: true, independentPublic: true, ciphertextOptIn: false },
      );
      const prev2 = await workspace.previewAttachmentCsv(
        cap2.receipt.id,
        pol2.receipt.revision,
        {
          delimiter: ',',
          timezone: 'UTC',
          confirmPartial: false,
          columns: [
            { type: 'string', scale: 0, unit: null, currency: null },
            { type: 'decimal', scale: 2, unit: null, currency: 'USD' },
          ],
        },
        signal,
      );
      const man2 = await workspace.confirmAttachmentCsv(prev2, false, signal);
      await workspace.beginBackupSession(true);
      const q2 = {
        version: 1 as const,
        datasetId: man2.source.id,
        revision: man2.source.revision,
        filters: [],
        groups: [],
        aggregates: [{ op: 'sum' as const, column: 'c2' }],
        order: [],
        limit: 50,
      };
      const res2 = await workspace.queryAttachmentCsv(man2, q2, signal);

      expect(
        await workspace.exportAttachmentCsv(res2, () => false, signal),
      ).toEqual({ status: 'cancelled', potentiallySent: false });
      expect(createSpy).not.toHaveBeenCalled();

      let reviewedCsv = '';
      const ok = await workspace.exportAttachmentCsv(
        res2,
        review => {
          reviewedCsv = review.csv;
          return true;
        },
        signal,
      );
      expect(ok).toEqual({ status: 'applied', potentiallySent: true });
      expect(reviewedCsv).toContain('"42.00"');
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(revokeSpy).toHaveBeenCalledWith('blob:authorized-csv-export');
    } finally {
      URL.createObjectURL = originalCreateObjectUrl;
      URL.revokeObjectURL = originalRevokeObjectUrl;
      workspace.close();
    }
  });
});
