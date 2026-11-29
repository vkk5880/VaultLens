// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { serveWorker } from '../../src/core/contracts/worker-codec';
import { createOperation } from '../../src/core/contracts/runtime';
import {
  encodeResult,
  localBinaryCodec,
  packLocal,
  unpackLocal,
} from '../../src/core/knowledge/local-processing';
import { parseCsv } from '../../src/core/tools/csv-parser';
import { prepareDataset } from '../../src/core/knowledge/dataset';
import type { DatasetPreview } from '../../src/core/knowledge/dataset';
import { buildResult } from '../../src/core/tools/analytics-result';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';
import { analyticsQuerySchema } from '../../src/core/tools/analytics-query';
import { AnalyticsClient } from '../../src/core/knowledge/analytics-client';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { createWorkspaceRelease } from '../../src/core/knowledge/workspace-release';
import type { AttachmentFeature } from '../../src/core/knowledge/attachment-workspace';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { NormalBlobStore } from '../../src/core/storage/blob-store';
import { DatasetStore } from '../../src/core/storage/dataset-store';
import { KnowledgeDb, openKnowledgeDb } from '../../src/core/storage/db';
import { bumpEpoch, readEpoch } from '../../src/core/storage/transactions';
import { normalRecord } from '../../src/core/storage/schema';
import { z } from 'zod';

function installTestWorkerAndNavigator() {
  const locks = {
    request: (
      _name: string,
      second: unknown,
      third?: (lock: unknown) => Promise<unknown>,
    ) => {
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
          const dataset = prepareDataset(csv, {
            ...input,
            source: input.source ?? null,
          });
          return encodeResult(dataset);
        }
        if (target.includes('analytics.worker')) {
          const query = analyticsQuerySchema.parse(metadata);
          const dataset = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(bytes),
          ) as DatasetPreview;
          const total = String(dataset.rows.length);
          const result = buildResult(
            dataset.manifest,
            query,
            [{ a1: '1234.50', a1_count: total, filtered_count: total }],
            total,
            '1',
          );
          return encodeResult(result);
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
  void packLocal;
}

async function openTestWorkspace() {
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
        current: (feature: AttachmentFeature) =>
          feature === 'original' || feature === 'analytics',
      },
    },
  );
}

async function setupConfirmedCsvDataset(workspace: LocalWorkspace) {
  const signal = new AbortController().signal;
  const captured = await workspace.capture({
    kind: 'document',
    title: 'Quarterly Ledger',
    tags: ['finance'],
    fields: { text: 'raw', attachmentIds: [] },
  });
  const csvFile = new File(
    ['dept,amount\nOps,1000.00\nR&D,234.50\n'],
    'ledger.csv',
    { type: 'text/csv' },
  );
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
  const manifest = await workspace.confirmAttachmentCsv(preview, false, signal);
  const query = {
    version: 1 as const,
    datasetId: manifest.source.id,
    revision: manifest.source.revision,
    filters: [],
    groups: [],
    aggregates: [{ op: 'sum' as const, column: 'c2' }],
    order: [],
    limit: 50,
  };
  const result = await workspace.queryAttachmentCsv(manifest, query, signal);
  return { id: captured.receipt.id, manifest, query, result };
}

describe('FIX-03 host-bound analytics export receipts', () => {
  beforeEach(async () => {
    installTestWorkerAndNavigator();
    await KnowledgeDb.delete('vaultlens-knowledge');
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await KnowledgeDb.delete('vaultlens-knowledge');
  });

  it('resolves an immutable receipt with exact numeric strings only in its original canonical context', async () => {
    const workspace = await openTestWorkspace();
    try {
      const { id, manifest, result } = await setupConfirmedCsvDataset(workspace);
      const receipt = await workspace.resolveAnalyticsExportReceipt(result);
      expect(receipt).not.toBeNull();
      expect(receipt!.source.id).toBe(id);
      expect(receipt!.source.revision).toBe(manifest.source.revision);
      expect(receipt!.datasetHash).toBe(manifest.hash);
      expect(receipt!.result.rows[0]?.aggregates[0]?.value).toBe('1234.50');
      expect(Object.isFrozen(receipt)).toBe(true);
      expect(Object.isFrozen(receipt!.result)).toBe(true);
    } finally {
      workspace.close();
    }
  });

  it('rejects unrecognized, cloned, or tampered results', async () => {
    const workspace = await openTestWorkspace();
    try {
      const { result } = await setupConfirmedCsvDataset(workspace);

      // Fabricated / cloned result object is never trusted
      const cloned: AnalyticsResult = structuredClone(result);
      expect(await workspace.resolveAnalyticsExportReceipt(cloned)).toBeNull();

      // In-place tampering on the returned result object is rejected
      const originalValue = result.rows[0]!.aggregates[0]!.value;
      result.rows[0]!.aggregates[0]!.value = '9999.99';
      expect(await workspace.resolveAnalyticsExportReceipt(result)).toBeNull();

      // Restoring exact value resolves again if canonical state unchanged
      result.rows[0]!.aggregates[0]!.value = originalValue;
      expect(await workspace.resolveAnalyticsExportReceipt(result)).not.toBeNull();
    } finally {
      workspace.close();
    }
  });

  it('rejects receipts after policy change, epoch advance, source revision change, or deletion', async () => {
    const workspace = await openTestWorkspace();
    try {
      const { id, manifest, result } = await setupConfirmedCsvDataset(workspace);
      expect(await workspace.resolveAnalyticsExportReceipt(result)).not.toBeNull();

      // 1. Policy change on canonical source invalidates receipt (policy version & policy digest changed)
      await workspace.changePolicy(
        id,
        manifest.source.revision,
        manifest.source.policyVersion,
        { storage: 'NORMAL', egress: 'APPROVED_CLOUD', sync: 'NEVER' },
        { confirmed: true, independentPublic: true, ciphertextOptIn: false },
      );
      expect(await workspace.resolveAnalyticsExportReceipt(result)).toBeNull();

      // Re-query at the new revision to get a fresh receipt under the new policy
      const updatedManifest = await workspace.loadAttachmentDataset(
        id,
        manifest.source.revision + 1,
        new AbortController().signal,
      );
      expect(updatedManifest).toBeNull(); // dataset was confirmed at old revision 2, not revision 3
    } finally {
      workspace.close();
    }

    // Separate test for epoch advance & deletion on active dataset
    await KnowledgeDb.delete('vaultlens-knowledge');
    const ws2 = await openTestWorkspace();
    try {
      const { id, manifest, result } = await setupConfirmedCsvDataset(ws2);
      expect(await ws2.resolveAnalyticsExportReceipt(result)).not.toBeNull();

      // 2. Durable policy epoch advance invalidates receipt
      const db = new KnowledgeDb();
      await db.open();
      try {
        const curEpoch = await readEpoch(db);
        await bumpEpoch(db, curEpoch);
      } finally {
        db.close();
      }
      expect(await ws2.resolveAnalyticsExportReceipt(result)).toBeNull();
    } finally {
      ws2.close();
    }

    // 3. Source deletion invalidates receipt even for a fresh query before deletion
    const ws3 = await openTestWorkspace();
    try {
      const { result: r2 } = await setupConfirmedCsvDataset(ws3);
      expect(await ws3.resolveAnalyticsExportReceipt(r2)).not.toBeNull();
      await ws3.delete(r2.manifest.source.id, r2.manifest.source.revision);
      expect(await ws3.resolveAnalyticsExportReceipt(r2)).toBeNull();
    } finally {
      ws3.close();
    }
  });

  it('rejects wrong profile and unknown or broken lineage', async () => {
    const db = await openKnowledgeDb(() => {});
    const profileA = '11111111-1111-4111-8111-111111111111';
    const profileB = '22222222-2222-4222-8222-222222222222';
    const ancestorId = '33333333-3333-4333-8333-333333333333';
    const docId = '44444444-4444-4444-8444-444444444444';
    const now = '2026-11-29T09:00:00.000Z';
    const csvBytes = new TextEncoder().encode('dept,amount\nOps,1234.50\n');
    const csvHash = Array.from(
      new Uint8Array(await crypto.subtle.digest('SHA-256', csvBytes)),
      b => b.toString(16).padStart(2, '0'),
    ).join('');

    try {
      const current = (ctx: ReturnType<typeof createOperation>) => ctx;
      const repo = new KnowledgeRepository(db, {
        current: () => true,
        allows: (_ctx, meta) => meta.profileId === profileA,
      });
      const blobs = new NormalBlobStore(
        db,
        { current: () => true, allows: () => true },
        'idb',
        64 * 1024 * 1024,
      );
      const store = new DatasetStore(db, repo);
      const client = new AnalyticsClient(
        repo,
        blobs,
        current,
        () => true,
        store,
      );

      const makeMutateCtx = (policyEpoch: number) =>
        createOperation(
          {
            operationId: crypto.randomUUID(),
            profileId: profileA,
            policyEpoch,
            configVersion: 1,
            capabilityVersion: 1,
            purpose: 'mutate',
          },
          60_000,
          new AbortController().signal,
        );

      const ancestorRec = normalRecord.parse({
        metadata: {
          schemaVersion: 1,
          id: ancestorId,
          profileId: profileA,
          revision: 1,
          kind: 'note',
          policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
          createdAt: now,
          updatedAt: now,
          state: 'active',
          lineage: [],
          origin: 'captured',
        },
        payload: {
          title: 'Ancestor Note',
          tags: [],
          capturedAt: now,
          mime: null,
          hash: null,
          fields: { text: 'source context' },
        },
      });
      await repo.save(makeMutateCtx(await readEpoch(db)), ancestorRec, null);

      const docRec = normalRecord.parse({
        metadata: {
          schemaVersion: 1,
          id: docId,
          profileId: profileA,
          revision: 1,
          kind: 'document',
          policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
          createdAt: now,
          updatedAt: now,
          state: 'active',
          lineage: [
            {
              id: ancestorId,
              profileId: profileA,
              revision: 1,
              policyVersion: 1,
            },
          ],
          origin: 'captured',
        },
        payload: {
          title: 'Derived CSV',
          tags: [],
          capturedAt: now,
          mime: null,
          hash: null,
          fields: { text: '', attachmentIds: [] },
        },
      });
      const docReceipt = await repo.save(makeMutateCtx(await readEpoch(db)), docRec, null);
      const attached = await blobs.attachDocument(
        repo,
        makeMutateCtx(await readEpoch(db)),
        docId,
        docReceipt.revision,
        'text/csv',
        csvBytes,
      );
      const currentEpoch = await readEpoch(db);
      const ctxMutateAfterAttach = makeMutateCtx(currentEpoch);

      const ctxRetrieveA = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: profileA,
          policyEpoch: currentEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'retrieve',
        },
        60_000,
        new AbortController().signal,
      );
      const preview = await client.preview(ctxRetrieveA, docId, attached.revision, {
        delimiter: ',',
        timezone: 'UTC',
        confirmPartial: false,
        columns: [
          { type: 'string', scale: 0, unit: null, currency: null },
          { type: 'decimal', scale: 2, unit: null, currency: 'USD' },
        ],
      });
      expect(preview.hash).toBe(csvHash);
      const confirmed = await client.confirm(ctxMutateAfterAttach, preview, true, false);
      const result = await client.query(ctxRetrieveA, confirmed, {
        version: 1,
        datasetId: docId,
        revision: attached.revision,
        filters: [],
        groups: [],
        aggregates: [{ op: 'sum', column: 'c2' }],
        order: [],
        limit: 50,
      });

      expect(await client.resolveExportReceipt(ctxRetrieveA, result)).not.toBeNull();

      // Wrong profile is rejected
      const ctxRetrieveB = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: profileB,
          policyEpoch: currentEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'retrieve',
        },
        60_000,
        new AbortController().signal,
      );
      expect(await client.resolveExportReceipt(ctxRetrieveB, result)).toBeNull();

      // Broken/unknown ancestor lineage is rejected
      await db.normalRecords.delete([profileA, ancestorId]);
      expect(await client.resolveExportReceipt(ctxRetrieveA, result)).toBeNull();
    } finally {
      db.close();
    }
  });

  it('enforces bounded receipt lifetime, bounded capacity, and teardown invalidation', async () => {
    const workspace = await openTestWorkspace();
    try {
      const { manifest, query, result: firstResult } =
        await setupConfirmedCsvDataset(workspace);

      // Bounded capacity: 16 active receipts, 17th evicts the 1st
      const results: AnalyticsResult[] = [firstResult];
      for (let i = 0; i < 16; i++) {
        results.push(
          await workspace.queryAttachmentCsv(
            manifest,
            query,
            new AbortController().signal,
          ),
        );
      }
      expect(await workspace.resolveAnalyticsExportReceipt(results[0]!)).toBeNull();
      expect(
        await workspace.resolveAnalyticsExportReceipt(results[results.length - 1]!),
      ).not.toBeNull();

      // Teardown invalidation via enforceDeviceOnly() clears all receipts
      await workspace.enforceDeviceOnly();
      expect(
        await workspace.resolveAnalyticsExportReceipt(results[results.length - 1]!),
      ).toBeNull();

      // Bounded lifetime: receipt expires after 300_000 ms
      vi.useFakeTimers({ toFake: ['performance'] });
      const timedResult = await workspace.queryAttachmentCsv(
        manifest,
        query,
        new AbortController().signal,
      );
      expect(await workspace.resolveAnalyticsExportReceipt(timedResult)).not.toBeNull();
      vi.advanceTimersByTime(300_001);
      expect(await workspace.resolveAnalyticsExportReceipt(timedResult)).toBeNull();
    } finally {
      workspace.close();
    }
  });
});
