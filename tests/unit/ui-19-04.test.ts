import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { createOperation } from '../../src/core/contracts/runtime';
import type { OperationContext } from '../../src/core/contracts/runtime';
import { normalRecord } from '../../src/core/storage/schema';
import type { NormalRecord } from '../../src/core/storage/schema';
import type { AnalyticsClient } from '../../src/core/knowledge/analytics-client';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { LocalWorkspace, createWorkspaceRelease } from '../../src/core/knowledge/local-workspace';
import { ToolRegistry } from '../../src/core/tools/registry';
import {
  AnalyticsResultHandoff,
  analyticsAgentDelegate,
  createWorkspaceAnalyticsDelegate,
} from '../../src/core/tools/analytics-agent-adapter';

const PROFILE_ID = '22222222-2222-4222-8222-222222222222';
const OP_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const DATASET_DOC_ID = '11111111-1111-4111-8111-111111111111';
const NOW = '2026-11-29T09:00:00.000Z';
const HASH_64 = 'b'.repeat(64);
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function makeContext(signal = new AbortController().signal, policyEpoch = 5): OperationContext {
  return createOperation(
    {
      operationId: OP_ID,
      profileId: PROFILE_ID,
      policyEpoch,
      configVersion: 1,
      capabilityVersion: 1,
      purpose: 'infer',
    },
    60_000,
    signal,
  );
}

function makeWorkbookDocRecord(revision = 2): NormalRecord {
  return normalRecord.parse({
    metadata: {
      schemaVersion: 1,
      id: DATASET_DOC_ID,
      profileId: PROFILE_ID,
      revision,
      kind: 'document',
      policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
      createdAt: NOW,
      updatedAt: NOW,
      state: 'active',
      lineage: [],
      origin: 'captured',
    },
    payload: {
      title: 'Q3 Workbook Ledger',
      tags: ['finance'],
      capturedAt: NOW,
      mime: XLSX_MIME,
      hash: HASH_64,
      fields: { text: 'Workbook summary', attachmentIds: [] },
    },
  });
}

function makeManifest(revision = 2, profileId = PROFILE_ID, partial = true): DatasetManifest {
  return {
    version: 1,
    source: { id: DATASET_DOC_ID, profileId, revision, policyVersion: 1 },
    hash: HASH_64,
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    worksheet: { name: 'Ledger', dateSystem: '1900', cachedFormulas: true },
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Spend', type: 'decimal', scale: 2, unit: 'invoice', currency: 'USD' },
    ],
    rowCount: 48,
    rejected: partial ? [5] : [],
    partial,
    nullCounts: [0, 0],
  };
}

describe('UI-19.04 analytics result handoff', () => {
  it('captures full AnalyticsResult metadata and exact decimals in one query while keeping ToolRegistry wire output unchanged', async () => {
    const controller = new AbortController();
    const ctx = makeContext(controller.signal, 5);
    const docRecord = makeWorkbookDocRecord(2);
    const manifest = makeManifest(2, PROFILE_ID, true);

    const repo = {
      read: vi.fn(async (_c: unknown, id: string) => (id === DATASET_DOC_ID ? docRecord : null)),
      scanLocal: vi.fn(async () => ({ records: [docRecord], partial: false })),
      assertEpoch: vi.fn(async () => {}),
    } as unknown as KnowledgeRepository;

    const querySpy = vi.fn(async (_c: unknown, m: DatasetManifest, query: unknown) => ({
      version: 1 as const,
      manifest: m,
      query,
      filteredRows: '48',
      groupCount: '55',
      truncated: true,
      rows: [
        {
          groups: ['Engineering'],
          aggregates: [{ value: '30000.50', denominator: '28' }],
          filteredRows: '28',
        },
        {
          groups: ['Operations'],
          aggregates: [{ value: '18210.25', denominator: '20' }],
          filteredRows: '20',
        },
      ],
    }));

    const client = { query: querySpy } as unknown as AnalyticsClient;
    const handoff = new AnalyticsResultHandoff();
    const delegate = analyticsAgentDelegate(
      {
        verified: () => true,
        current: async () => true,
        resolve: async (_c, src) =>
          src.id === DATASET_DOC_ID ? { client, manifest, columns: ['c1', 'c2'] } : null,
      },
      handoff,
    );

    const registry = new ToolRegistry(
      ctx,
      repo,
      {
        current: async () => true,
        modelReadVerified: () => true,
        propose: async () => {},
      },
      delegate,
    );

    // Mint an operation-scoped handle via query_records
    const searchOut = await registry.execute('query_records', {
      kind: 'document',
      filters: [],
      sort: { field: 'title', direction: 'asc' },
      limit: 5,
    });
    expect(searchOut.status).toBe('ok');
    if (searchOut.status !== 'ok' || !('rows' in searchOut.value) || 'handle' in searchOut.value) {
      throw new Error('Expected rows');
    }
    const mintedHandle = searchOut.value.rows[0]!.handle;

    const aggOut = await registry.execute('aggregate_dataset', {
      handle: mintedHandle,
      column: 'c2',
      operation: 'sum',
      groupBy: 'c1',
      filters: [],
    });

    // Single DuckDB query ran
    expect(querySpy).toHaveBeenCalledTimes(1);

    // Wire output returned to ToolRegistry / BoundedAgent is completely unchanged and compact
    expect(aggOut).toEqual({
      status: 'ok',
      value: {
        handle: mintedHandle,
        revision: 2,
        complete: false,
        filteredRows: '48',
        rows: [
          { groups: ['Engineering'], value: '30000.50', denominator: '28' },
          { groups: ['Operations'], value: '18210.25', denominator: '20' },
        ],
      },
    });

    // Full AnalyticsResult with exact decimals, currency, scale, worksheet, truncated, and partial is captured
    const captured = handoff.readEntry(ctx.operationId, mintedHandle, 2, {
      profileId: PROFILE_ID,
      policyEpoch: 5,
    });
    expect(captured).not.toBeNull();
    expect(captured?.truncated).toBe(true);
    expect(captured?.partial).toBe(true);
    expect(captured?.complete).toBe(false);
    expect(captured?.result.manifest.columns[1]).toMatchObject({
      id: 'c2',
      type: 'decimal',
      scale: 2,
      unit: 'invoice',
      currency: 'USD',
    });
    expect(captured?.result.manifest.worksheet).toEqual({
      name: 'Ledger',
      dateSystem: '1900',
      cachedFormulas: true,
    });
    expect(captured?.result.groupCount).toBe('55');
    expect(captured?.result.rows[0]?.aggregates[0]?.value).toBe('30000.50');
  });

  it('denies and clears handoff entries on revision mismatch, policyEpoch mismatch, abort signal, non-current admission, and operation completion', async () => {
    const controller = new AbortController();
    const ctx = makeContext(controller.signal, 5);
    const manifest = makeManifest(2, PROFILE_ID, false);
    const handle = '44444444-4444-4444-8444-444444444444';

    let isCurrent = true;
    let returnedManifest = manifest;

    const handoff = new AnalyticsResultHandoff();
    const delegate = analyticsAgentDelegate(
      {
        verified: () => true,
        current: async () => isCurrent,
        resolve: async () => ({
          client: {
            query: async (_c: unknown, _m: DatasetManifest, query: unknown) => ({
              version: 1 as const,
              manifest: returnedManifest,
              query: { ...(query as Record<string, unknown>), revision: returnedManifest.source.revision },
              filteredRows: '10',
              groupCount: '1',
              truncated: false,
              rows: [
                {
                  groups: ['Finance'],
                  aggregates: [{ value: '500.00', denominator: '10' }],
                  filteredRows: '10',
                },
              ],
            }),
          } as unknown as AnalyticsClient,
          manifest,
          columns: ['c1', 'c2'],
        }),
      },
      handoff,
    );

    await delegate.run(
      ctx,
      { handle, column: 'c2', operation: 'sum', groupBy: 'c1', filters: [] },
      manifest.source,
      controller.signal,
    );

    // Wrong revision is denied without returning stale result
    expect(handoff.read(ctx.operationId, handle, 999)).toBeNull();
    expect(handoff.read(ctx.operationId, handle, 2)).not.toBeNull();

    // PolicyEpoch mismatch purges the operation bucket immediately
    expect(handoff.read(ctx.operationId, handle, 2, { policyEpoch: 6 })).toBeNull();
    expect(handoff.read(ctx.operationId, handle, 2, { policyEpoch: 5 })).toBeNull();

    // Re-capture and verify abort clears immediately
    await delegate.run(
      ctx,
      { handle, column: 'c2', operation: 'sum', groupBy: 'c1', filters: [] },
      manifest.source,
      controller.signal,
    );
    expect(handoff.read(ctx.operationId, handle, 2)).not.toBeNull();
    controller.abort();
    expect(handoff.read(ctx.operationId, handle, 2)).toBeNull();

    // Stale manifest revision returned from query is rejected and never stored
    const ctx2 = makeContext(new AbortController().signal, 5);
    returnedManifest = makeManifest(3, PROFILE_ID, false);
    await expect(
      delegate.run(
        ctx2,
        { handle, column: 'c2', operation: 'sum', groupBy: 'c1', filters: [] },
        manifest.source,
        ctx2.signal,
      ),
    ).rejects.toThrow('STALE_OPERATION');
    expect(handoff.read(ctx2.operationId, handle, 2)).toBeNull();
    expect(handoff.read(ctx2.operationId, handle, 3)).toBeNull();

    // Non-current admission discards result and never records
    returnedManifest = manifest;
    isCurrent = false;
    await expect(
      delegate.run(
        ctx2,
        { handle, column: 'c2', operation: 'sum', groupBy: 'c1', filters: [] },
        manifest.source,
        ctx2.signal,
      ),
    ).rejects.toThrow('POLICY_DENIED');
    expect(handoff.read(ctx2.operationId, handle, 2)).toBeNull();
  });

  it('wires handoff into createWorkspaceAnalyticsDelegate and LocalWorkspace lifecycle teardown', async () => {
    const handoff = new AnalyticsResultHandoff();
    const controller = new AbortController();
    const ctx = makeContext(controller.signal, 1);
    const manifest = makeManifest(1, PROFILE_ID, false);
    const handle = '55555555-5555-4555-8555-555555555555';

    const wsDelegate = createWorkspaceAnalyticsDelegate(
      {
        available: () => true,
        current: async () => !controller.signal.aborted,
        loadManifest: async () => manifest,
        queryDataset: async (_c, m, query) => ({
          version: 1,
          manifest: m,
          query: query as DatasetManifest extends never ? never : ReturnType<typeof Object.assign>,
          filteredRows: '48',
          groupCount: '1',
          truncated: false,
          rows: [
            {
              groups: ['Engineering'],
              aggregates: [{ value: '1234.56', denominator: '48' }],
              filteredRows: '48',
            },
          ],
        }),
      },
      handoff,
    );

    const summary = await wsDelegate.run(
      ctx,
      { handle, column: 'c2', operation: 'sum', groupBy: 'c1', filters: [] },
      manifest.source,
      controller.signal,
    );
    expect(summary).toEqual({
      handle,
      revision: 1,
      complete: true,
      filteredRows: '48',
      rows: [{ groups: ['Engineering'], value: '1234.56', denominator: '48' }],
    });
    expect(handoff.read(ctx.operationId, handle, 1)?.rows[0]?.aggregates[0]?.value).toBe('1234.56');

    const completed = handoff.completeOperation(ctx.operationId, {
      profileId: PROFILE_ID,
      policyEpoch: 1,
    });
    expect(completed.get(handle)?.result.rows[0]?.aggregates[0]?.value).toBe('1234.56');
    expect(handoff.read(ctx.operationId, handle, 1)).toBeNull();

    // Verify LocalWorkspace shares and clears handoff on cancelAI / close
    const locks = {
      request: (_name: string, second: unknown, third?: () => Promise<unknown>) =>
        typeof second === 'function' ? (second as () => Promise<unknown>)() : third!(),
    };
    const baseNav = globalThis.navigator;
    vi.stubGlobal(
      'navigator',
      baseNav
        ? new Proxy(baseNav, {
            get(target, prop) {
              if (prop === 'locks') return locks;
              const v = Reflect.get(target, prop, target);
              return typeof v === 'function' ? v.bind(target) : v;
            },
            has(target, prop) {
              return prop === 'locks' || Reflect.has(target, prop);
            },
          })
        : { locks },
    );

    const sharedHandoff = new AnalyticsResultHandoff();
    const injectedDelegate = analyticsAgentDelegate(
      {
        verified: () => true,
        current: async () => true,
        resolve: async () => null,
      },
      sharedHandoff,
    );

    const baseRelease = createWorkspaceRelease({});
    let workspace: LocalWorkspace | undefined;
    try {
      workspace = await LocalWorkspace.open(
        () => {},
        () => {},
        undefined,
        () => undefined,
        () => false,
        () => false,
        {
          ...baseRelease,
          inference: {
            device: {
              config: { state: 'disabled', reason: 'INVALID_CONFIG' },
              preparedOffline: () => false,
              current: () => false,
              structured: () => false,
            },
            analytics: injectedDelegate,
            contextChars: 8192,
            deletionVerified: () => false,
          },
        },
      );

      const seededCtx = makeContext(new AbortController().signal, 1);
      sharedHandoff.record(seededCtx, handle, manifest.source, {
        version: 1,
        manifest,
        query: {
          version: 1,
          datasetId: DATASET_DOC_ID,
          revision: 1,
          filters: [],
          groups: ['c1'],
          aggregates: [{ op: 'sum', column: 'c2' }],
          order: [],
          limit: 50,
        },
        filteredRows: '48',
        groupCount: '1',
        truncated: false,
        rows: [
          {
            groups: ['Engineering'],
            aggregates: [{ value: '1234.56', denominator: '48' }],
            filteredRows: '48',
          },
        ],
      });
      expect(sharedHandoff.read(seededCtx.operationId, handle, 1)).not.toBeNull();

      workspace.cancelAI();
      expect(sharedHandoff.read(seededCtx.operationId, handle, 1)).toBeNull();
      expect(workspace.readAnalyticsHandoff(OP_ID, handle, 1)).toBeNull();
    } finally {
      workspace?.close();
      vi.unstubAllGlobals();
    }
  });
});
