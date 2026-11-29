// @vitest-environment node
import 'fake-indexeddb/auto';
import { zipSync, strToU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serveWorker } from '../../src/core/contracts/worker-codec';
import {
  decodeResult,
  encodeResult,
  localBinaryCodec,
  packLocal,
  unpackLocal,
} from '../../src/core/knowledge/local-processing';
import { parseCsv } from '../../src/core/tools/csv-parser';
import { prepareDataset } from '../../src/core/knowledge/dataset';
import { extractOffice } from '../../src/core/knowledge/office-import';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { createWorkspaceRelease } from '../../src/core/knowledge/workspace-release';
import type { AttachmentFeature } from '../../src/core/knowledge/attachment-workspace';
import { KnowledgeDb } from '../../src/core/storage/db';
import { bumpEpoch, readEpoch } from '../../src/core/storage/transactions';
import { z } from 'zod';

interface WorkerHook {
  beforeComplete?: (() => Promise<void> | void) | undefined;
}

const workerHook: WorkerHook = {};

function installTestWorkerAndNavigator() {
  const locks = {
    request: (_name: string, second: unknown, third?: (lock: unknown) => Promise<unknown>) => {
      if (typeof second === 'function') {
        return (second as (lock: unknown) => Promise<unknown>)({});
      }
      return third!({});
    },
  };
  const baseNav = globalThis.navigator;
  vi.stubGlobal(
    'navigator',
    baseNav
      ? new Proxy(baseNav, {
          get(target, prop) {
            if (prop === 'locks') return locks;
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
          has(target, prop) {
            return prop === 'locks' || Reflect.has(target, prop);
          },
        })
      : { locks },
  );

  class FakeWorker {
    private readonly hostListeners = new Set<(event: MessageEvent<unknown>) => void>();
    private readonly workerListeners = new Set<(event: MessageEvent<unknown>) => void>();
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
              listener({ data: value, ports: [] } as unknown as MessageEvent<unknown>);
            }
          });
        },
      };

      serveWorker(endpoint, localBinaryCodec, async (packet, ctx) => {
        const { metadata, bytes } = unpackLocal(packet);
        const check = () => {
          if (ctx.signal.aborted || performance.now() >= ctx.deadline) {
            throw new Error('CANCELLED');
          }
        };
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
          const dataset = prepareDataset(csv, {
            ...input,
            source: input.source ?? null,
          });
          if (workerHook.beforeComplete) await workerHook.beforeComplete();
          return encodeResult(dataset);
        }
        if (target.includes('office.worker')) {
          const inspect = z.object({ format: z.enum(['docx', 'xlsx']) }).parse(metadata);
          const result = extractOffice(bytes, inspect.format, check);
          if (workerHook.beforeComplete) await workerHook.beforeComplete();
          return encodeResult(result);
        }
        throw new Error('UNSUPPORTED_WORKER');
      });
    }

    addEventListener(type: string, listener: (event: MessageEvent<unknown>) => void) {
      if (type === 'message') this.hostListeners.add(listener);
    }

    removeEventListener(type: string, listener: (event: MessageEvent<unknown>) => void) {
      if (type === 'message') this.hostListeners.delete(listener);
    }

    postMessage(value: unknown) {
      if (this.terminated) return;
      queueMicrotask(() => {
        if (this.terminated) return;
        for (const listener of this.workerListeners) {
          listener({ data: value, ports: [] } as unknown as MessageEvent<unknown>);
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
  // Ensure packLocal/decodeResult helpers remain referenced cleanly
  void packLocal;
  void decodeResult;
}

function buildMultiSheetWorkbook(): Uint8Array {
  const summaryRows = Array.from({ length: 125 }, (_, i) => {
    const r = i + 1;
    return `<row r="${r}"><c r="A${r}" t="inlineStr"><is><t>Item ${r}</t></is></c><c r="B${r}" t="n"><v>${r * 10}</v></c></row>`;
  }).join('');

  const ledgerXml = [
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
    '<row r="1"><c r="A1" t="inlineStr"><is><t>Account</t></is></c><c r="B1" t="inlineStr"><is><t>Balance</t></is></c></row>',
    '<row r="2"><c r="A2" t="inlineStr"><is><t>Ops</t></is></c><c r="B2" t="n"><f>SUM(C1:C2)</f><v>42</v></c></row>',
    '<row r="3"><c r="A3" t="inlineStr"><is><t>Uncached</t></is></c><c r="B3" t="n"><f>1+1</f></c></row>',
    '</sheetData></worksheet>',
  ].join('');

  const summaryXml = [
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>',
    summaryRows,
    '</sheetData></worksheet>',
  ].join('');

  const workbookXml = [
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    '<workbookPr date1904="1"/>',
    '<sheets>',
    '<sheet name="Ledger" sheetId="1" r:id="rId1"/>',
    '<sheet name="Summary" sheetId="2" r:id="rId2"/>',
    '</sheets>',
    '</workbook>',
  ].join('');

  const relsXml = [
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>',
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>',
    '</Relationships>',
  ].join('');

  return zipSync(
    {
      '[Content_Types].xml': strToU8('<Types/>'),
      'xl/workbook.xml': strToU8(workbookXml),
      'xl/_rels/workbook.xml.rels': strToU8(relsXml),
      'xl/worksheets/sheet1.xml': strToU8(ledgerXml),
      'xl/worksheets/sheet2.xml': strToU8(summaryXml),
    },
    { level: 0 },
  );
}

function makeCsvFile(rowCount: number): File {
  const lines = ['dept,amount'];
  for (let i = 1; i <= rowCount; i++) {
    lines.push(`Dept${i},${i}.50`);
  }
  return new File([lines.join('\n')], 'spend.csv', { type: 'text/csv' });
}

async function openAttachmentWorkspace(gates: {
  original: boolean;
  analytics: boolean;
  office: boolean;
}) {
  const baseRelease = createWorkspaceRelease({});
  return LocalWorkspace.open(
    () => {},
    () => {},
    undefined,
    () => undefined,
    () => false,
    () => false,
    {
      ...baseRelease,
      attachments: {
        current: (feature: AttachmentFeature) => {
          if (feature === 'original') return gates.original;
          if (feature === 'analytics') return gates.analytics;
          if (feature === 'office') return gates.office;
          return false;
        },
      },
    },
  );
}

describe('UI-19.16 authorized bounded dataset and workbook page facade', () => {
  beforeEach(() => {
    installTestWorkerAndNavigator();
    workerHook.beforeComplete = undefined;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    const db = new KnowledgeDb();
    await db.delete();
  });

  it('returns bounded <=100-row dataset pages with manifest and totalRows, and fails closed on invalid bounds or stale state', async () => {
    const gates = { original: true, analytics: true, office: true };
    const workspace = await openAttachmentWorkspace(gates);
    try {
      const doc = await workspace.capture({
        kind: 'document',
        title: 'Large Spend CSV',
        tags: ['finance'],
        fields: { text: 'CSV dataset document', attachmentIds: [] },
      });
      const attachReceipt = await workspace.attachOriginal(
        doc.receipt.id,
        doc.receipt.revision,
        makeCsvFile(150),
        new AbortController().signal,
      );
      const manifest = await workspace.previewAttachmentCsv(
        doc.receipt.id,
        attachReceipt.revision,
        {
          columns: [
            { type: 'string', scale: 0, unit: null, currency: null },
            { type: 'decimal', scale: 2, unit: null, currency: 'USD' },
          ],
          timezone: 'UTC',
          delimiter: ',',
          confirmPartial: false,
        },
        new AbortController().signal,
      );
      await workspace.confirmAttachmentCsv(manifest, false, new AbortController().signal);

      // Page 1: 100 rows
      const page1 = await workspace.readAttachmentDatasetPage(
        doc.receipt.id,
        attachReceipt.revision,
        0,
        100,
        new AbortController().signal,
      );
      expect(page1).not.toBeNull();
      expect(page1?.totalRows).toBe(150);
      expect(page1?.offset).toBe(0);
      expect(page1?.limit).toBe(100);
      expect(page1?.rows).toHaveLength(100);
      expect(page1?.rows[0]?.cells).toEqual(['Dept1', '1.50']);
      expect(page1?.manifest.source.revision).toBe(attachReceipt.revision);

      // Page 2: remaining 50 rows
      const page2 = await workspace.readAttachmentDatasetPage(
        doc.receipt.id,
        attachReceipt.revision,
        100,
        100,
        new AbortController().signal,
      );
      expect(page2?.totalRows).toBe(150);
      expect(page2?.rows).toHaveLength(50);
      expect(page2?.rows[0]?.cells).toEqual(['Dept101', '101.50']);
      expect(page2?.rows[49]?.cells).toEqual(['Dept150', '150.50']);

      // Fail closed on invalid bounds, wrong revision, abort, disabled gate, and epoch advance
      await expect(
        workspace.readAttachmentDatasetPage(
          doc.receipt.id,
          attachReceipt.revision,
          0,
          101,
          new AbortController().signal,
        ),
      ).rejects.toThrow('INVALID_INPUT');
      await expect(
        workspace.readAttachmentDatasetPage(
          doc.receipt.id,
          attachReceipt.revision,
          -1,
          50,
          new AbortController().signal,
        ),
      ).rejects.toThrow('INVALID_INPUT');
      await expect(
        workspace.readAttachmentDatasetPage(
          doc.receipt.id,
          attachReceipt.revision + 1,
          0,
          50,
          new AbortController().signal,
        ),
      ).rejects.toThrow();

      const aborted = new AbortController();
      aborted.abort();
      await expect(
        workspace.readAttachmentDatasetPage(
          doc.receipt.id,
          attachReceipt.revision,
          0,
          50,
          aborted.signal,
        ),
      ).rejects.toThrow();

      gates.analytics = false;
      await expect(
        workspace.readAttachmentDatasetPage(
          doc.receipt.id,
          attachReceipt.revision,
          0,
          50,
          new AbortController().signal,
        ),
      ).rejects.toThrow('MODEL_UNAVAILABLE');
      gates.analytics = true;

      // Advance epoch externally -> STALE_OPERATION
      const epochDb = new KnowledgeDb();
      await epochDb.open();
      try {
        await bumpEpoch(epochDb, await readEpoch(epochDb));
      } finally {
        epochDb.close();
      }
      // Next call with stale record or deleted record fails closed
      await workspace.delete(doc.receipt.id, attachReceipt.revision);
      await expect(
        workspace.readAttachmentDatasetPage(
          doc.receipt.id,
          attachReceipt.revision,
          0,
          50,
          new AbortController().signal,
        ),
      ).rejects.toThrow();
    } finally {
      workspace.close();
    }
  });

  it('reads multi-sheet .xlsx workbook pages via office+analytics gates without formula execution', async () => {
    const gates = { original: true, analytics: true, office: true };
    const workspace = await openAttachmentWorkspace(gates);
    try {
      const workbookBytes = buildMultiSheetWorkbook();
      const file = new File(
        [new Uint8Array(workbookBytes)],
        'ledger.xlsx',
        { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
      );
      const doc = await workspace.capture({
        kind: 'document',
        title: 'Multi-sheet Workbook',
        tags: ['finance'],
        fields: { text: 'Workbook document', attachmentIds: [] },
      });
      const attachReceipt = await workspace.attachOriginal(
        doc.receipt.id,
        doc.receipt.revision,
        file,
        new AbortController().signal,
      );

      // Default sheet (Ledger) inspects cached formulas without executing formulas
      const ledgerPage = await workspace.readAttachmentWorkbookSheetPage(
        doc.receipt.id,
        attachReceipt.revision,
        undefined,
        0,
        100,
        new AbortController().signal,
      );
      expect(ledgerPage.sheetNames).toEqual(['Ledger', 'Summary']);
      expect(ledgerPage.sheetName).toBe('Ledger');
      expect(ledgerPage.dateSystem).toBe('1904');
      expect(ledgerPage.cachedFormulas).toBe(true);
      expect(ledgerPage.cachedFormulasNotice).toContain('Cached');
      expect(ledgerPage.totalRows).toBe(3);
      expect(ledgerPage.rows[1]?.cells).toEqual(['Ops', '42']);
      expect(ledgerPage.rows[1]?.formulaCached).toEqual([false, true]);
      expect(ledgerPage.rows[2]?.cells).toEqual(['Uncached', null]);
      expect(ledgerPage.rows[2]?.cellKinds).toEqual(['string', 'formula-missing']);

      // Explicit second sheet (Summary) bounded pagination (offset 100, limit 50 -> 25 rows)
      const summaryPage2 = await workspace.readAttachmentWorkbookSheetPage(
        doc.receipt.id,
        attachReceipt.revision,
        'Summary',
        100,
        50,
        new AbortController().signal,
      );
      expect(summaryPage2.sheetName).toBe('Summary');
      expect(summaryPage2.cachedFormulas).toBe(false);
      expect(summaryPage2.cachedFormulasNotice).toBeNull();
      expect(summaryPage2.totalRows).toBe(125);
      expect(summaryPage2.rows).toHaveLength(25);
      expect(summaryPage2.rows[0]?.rowNumber).toBe(101);
      expect(summaryPage2.rows[0]?.cells).toEqual(['Item 101', '1010']);

      // Unknown sheet fails closed
      await expect(
        workspace.readAttachmentWorkbookSheetPage(
          doc.receipt.id,
          attachReceipt.revision,
          'MissingSheet',
          0,
          50,
          new AbortController().signal,
        ),
      ).rejects.toThrow('INVALID_INPUT');

      // Disabled office or analytics gate fails closed
      gates.office = false;
      await expect(
        workspace.readAttachmentWorkbookSheetPage(
          doc.receipt.id,
          attachReceipt.revision,
          undefined,
          0,
          50,
          new AbortController().signal,
        ),
      ).rejects.toThrow('MODEL_UNAVAILABLE');
      gates.office = true;

      gates.analytics = false;
      await expect(
        workspace.readAttachmentWorkbookSheetPage(
          doc.receipt.id,
          attachReceipt.revision,
          undefined,
          0,
          50,
          new AbortController().signal,
        ),
      ).rejects.toThrow('MODEL_UNAVAILABLE');
      gates.analytics = true;

      // Limit > 100 and negative offset fail closed
      await expect(
        workspace.readAttachmentWorkbookSheetPage(
          doc.receipt.id,
          attachReceipt.revision,
          undefined,
          0,
          101,
          new AbortController().signal,
        ),
      ).rejects.toThrow('INVALID_INPUT');

      // Mid-operation policyEpoch advance inside worker fails closed with STALE_OPERATION
      workerHook.beforeComplete = async () => {
        const epochDb = new KnowledgeDb();
        await epochDb.open();
        try {
          await bumpEpoch(epochDb, await readEpoch(epochDb));
        } finally {
          epochDb.close();
        }
      };
      await expect(
        workspace.readAttachmentWorkbookSheetPage(
          doc.receipt.id,
          attachReceipt.revision,
          undefined,
          0,
          50,
          new AbortController().signal,
        ),
      ).rejects.toThrow();
    } finally {
      workspace.close();
    }
  });
});
