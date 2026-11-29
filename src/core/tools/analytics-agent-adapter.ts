import type { AnalyticsClient } from '../knowledge/analytics-client';
import type { DatasetManifest } from '../knowledge/dataset';
import type { OperationContext } from '../contracts/runtime';
import type { Source } from '../contracts/domain';
import type { AnalyticsArgs, AnalyticsDelegate } from './registry';
import { resultSchema } from './analytics-result';
import type { AnalyticsResult } from './analytics-result';
import { z } from 'zod';

const compactResultSchema = z
  .object({
    handle: z.string().uuid(),
    revision: z.number().int().positive().safe(),
    complete: z.boolean(),
    filteredRows: z.string().regex(/^\d{1,6}$/),
    rows: z
      .array(
        z
          .object({
            groups: z.array(z.string().max(1024).nullable()).max(2),
            value: z.string().max(128).nullable(),
            denominator: z.string().regex(/^\d{1,6}$/),
          })
          .strict(),
      )
      .max(50),
  })
  .strict();

const MAX_HANDOFF_OPERATIONS = 16;
const MAX_HANDOFF_RESULTS_PER_OPERATION = 16;

export interface CapturedAnalyticsEntry {
  readonly operationId: string;
  readonly handle: string;
  readonly source: Source;
  readonly revision: number;
  readonly policyEpoch: number;
  readonly complete: boolean;
  readonly partial: boolean;
  readonly truncated: boolean;
  readonly result: AnalyticsResult;
}

export interface AnalyticsHandoffScope {
  readonly profileId?: string;
  readonly policyEpoch?: number;
}

interface OperationBucket {
  readonly operationId: string;
  readonly profileId: string;
  readonly policyEpoch: number;
  readonly signal: AbortSignal;
  readonly entries: Map<string, CapturedAnalyticsEntry>;
  readonly dispose: () => void;
}

function entryKey(handle: string, revision: number): string {
  return `${handle}:${revision}`;
}

/**
 * Bounded operation-scoped host handoff collector preserving validated `AnalyticsResult`
 * outputs keyed by `(operationId, handle, revision)` without altering `ToolRegistry` wire output.
 */
export class AnalyticsResultHandoff {
  readonly #buckets = new Map<string, OperationBucket>();

  private matchesScope(bucket: OperationBucket, scope?: AnalyticsHandoffScope): boolean {
    if (bucket.signal.aborted) return false;
    if (scope?.profileId !== undefined && bucket.profileId !== scope.profileId) return false;
    if (scope?.policyEpoch !== undefined && bucket.policyEpoch !== scope.policyEpoch) return false;
    return true;
  }

  record(
    ctx: OperationContext,
    handle: string,
    source: Source,
    candidateResult: unknown,
  ): CapturedAnalyticsEntry | null {
    if (ctx.signal.aborted || performance.now() >= ctx.deadline) {
      this.clearOperation(ctx.operationId);
      return null;
    }
    const parsed = resultSchema.safeParse(candidateResult);
    if (!parsed.success) return null;
    const validated = parsed.data;
    const manifestSource = validated.manifest.source;
    if (
      manifestSource.id !== source.id ||
      manifestSource.profileId !== ctx.profileId ||
      source.profileId !== ctx.profileId ||
      manifestSource.revision !== source.revision ||
      validated.query.revision !== source.revision ||
      manifestSource.policyVersion !== source.policyVersion
    ) {
      this.clearOperation(ctx.operationId);
      return null;
    }

    let bucket = this.#buckets.get(ctx.operationId);
    if (
      bucket &&
      (bucket.profileId !== ctx.profileId ||
        bucket.policyEpoch !== ctx.policyEpoch ||
        bucket.signal !== ctx.signal)
    ) {
      this.clearOperation(ctx.operationId);
      bucket = undefined;
    }

    if (!bucket) {
      while (this.#buckets.size >= MAX_HANDOFF_OPERATIONS) {
        const oldestKey = this.#buckets.keys().next().value;
        if (oldestKey === undefined) break;
        this.clearOperation(oldestKey);
      }
      const onAbort = () => this.clearOperation(ctx.operationId);
      ctx.signal.addEventListener('abort', onAbort, { once: true });
      bucket = {
        operationId: ctx.operationId,
        profileId: ctx.profileId,
        policyEpoch: ctx.policyEpoch,
        signal: ctx.signal,
        entries: new Map(),
        dispose: () => ctx.signal.removeEventListener('abort', onAbort),
      };
      this.#buckets.set(ctx.operationId, bucket);
    }

    if (ctx.signal.aborted) {
      this.clearOperation(ctx.operationId);
      return null;
    }

    const key = entryKey(handle, source.revision);
    if (!bucket.entries.has(key) && bucket.entries.size >= MAX_HANDOFF_RESULTS_PER_OPERATION) {
      const oldestEntryKey = bucket.entries.keys().next().value;
      if (oldestEntryKey !== undefined) bucket.entries.delete(oldestEntryKey);
    }

    const entry: CapturedAnalyticsEntry = Object.freeze({
      operationId: ctx.operationId,
      handle,
      source: Object.freeze({ ...source }),
      revision: source.revision,
      policyEpoch: ctx.policyEpoch,
      complete: !validated.truncated && !validated.manifest.partial,
      partial: validated.manifest.partial,
      truncated: validated.truncated,
      result: validated,
    });
    bucket.entries.set(key, entry);
    return entry;
  }

  readEntry(
    operationId: string,
    handle: string,
    expectedRevision: number,
    scope?: AnalyticsHandoffScope,
  ): CapturedAnalyticsEntry | null {
    const bucket = this.#buckets.get(operationId);
    if (!bucket) return null;
    if (!this.matchesScope(bucket, scope)) {
      this.clearOperation(operationId);
      return null;
    }
    const entry = bucket.entries.get(entryKey(handle, expectedRevision));
    if (!entry) return null;
    if (
      entry.revision !== expectedRevision ||
      entry.source.revision !== expectedRevision ||
      entry.result.manifest.source.revision !== expectedRevision
    ) {
      bucket.entries.delete(entryKey(handle, expectedRevision));
      return null;
    }
    return entry;
  }

  read(
    operationId: string,
    handle: string,
    expectedRevision: number,
    scope?: AnalyticsHandoffScope,
  ): AnalyticsResult | null {
    return this.readEntry(operationId, handle, expectedRevision, scope)?.result ?? null;
  }

  listOperation(
    operationId: string,
    scope?: AnalyticsHandoffScope,
  ): ReadonlyMap<string, CapturedAnalyticsEntry> {
    const bucket = this.#buckets.get(operationId);
    if (!bucket) return new Map();
    if (!this.matchesScope(bucket, scope)) {
      this.clearOperation(operationId);
      return new Map();
    }
    const byHandle = new Map<string, CapturedAnalyticsEntry>();
    for (const entry of bucket.entries.values()) {
      if (entry.result.manifest.source.revision === entry.revision) {
        byHandle.set(entry.handle, entry);
      }
    }
    return byHandle;
  }

  completeOperation(
    operationId: string,
    scope?: AnalyticsHandoffScope,
  ): ReadonlyMap<string, CapturedAnalyticsEntry> {
    const snapshot = this.listOperation(operationId, scope);
    this.clearOperation(operationId);
    return snapshot;
  }

  clearOperation(operationId: string): void {
    const bucket = this.#buckets.get(operationId);
    if (!bucket) return;
    this.#buckets.delete(operationId);
    bucket.dispose();
    bucket.entries.clear();
  }

  invalidateEpoch(currentPolicyEpoch: number): void {
    for (const [operationId, bucket] of [...this.#buckets.entries()]) {
      if (bucket.policyEpoch !== currentPolicyEpoch || bucket.signal.aborted) {
        this.clearOperation(operationId);
      }
    }
  }

  clearAll(): void {
    for (const operationId of [...this.#buckets.keys()]) {
      this.clearOperation(operationId);
    }
  }
}

export function createAnalyticsResultHandoff(): AnalyticsResultHandoff {
  return new AnalyticsResultHandoff();
}

interface ApprovedDataset {
  client: AnalyticsClient;
  manifest: DatasetManifest;
  /** Host-owned approved column allowlist, not discovered by the model. */
  columns: readonly string[];
}

export interface AnalyticsAdmission {
  verified(): boolean;
  current(ctx: OperationContext): Promise<boolean>;
  resolve(ctx: OperationContext, source: Source): Promise<ApprovedDataset | null>;
}

export type AnalyticsAgentDelegateWithHandoff = AnalyticsDelegate & {
  readonly handoff: AnalyticsResultHandoff;
};

export interface WorkspaceAnalyticsHost {
  available(): boolean;
  current(ctx: OperationContext): Promise<boolean>;
  loadManifest(ctx: OperationContext, id: string, revision: number): Promise<DatasetManifest | null>;
  queryDataset(
    ctx: OperationContext,
    manifest: DatasetManifest,
    query: unknown,
  ): Promise<AnalyticsResult>;
}

function toCompactSummary(handle: string, revision: number, answer: AnalyticsResult) {
  return compactResultSchema.parse({
    handle,
    revision,
    complete: !answer.truncated && !answer.manifest.partial,
    filteredRows: answer.filteredRows,
    rows: answer.rows.map(row => {
      const cell = row.aggregates[0];
      if (!cell) throw new Error('INVALID_INPUT');
      return { groups: row.groups, value: cell.value, denominator: cell.denominator };
    }),
  });
}

/** Bridge to Group 05's actual query client. No SQL, raw rows or canonical IDs enter model output. */
export function analyticsAgentDelegate(
  admission: AnalyticsAdmission,
  handoff: AnalyticsResultHandoff = new AnalyticsResultHandoff(),
): AnalyticsAgentDelegateWithHandoff {
  return Object.freeze({
    handoff,
    verified: () => admission.verified(),
    validate: (value: unknown) => compactResultSchema.safeParse(value).success,
    async run(ctx: OperationContext, args: AnalyticsArgs, source: Source, signal: AbortSignal) {
      const check = async () => {
        if (
          signal.aborted ||
          ctx.signal.aborted ||
          !admission.verified() ||
          !(await admission.current(ctx))
        ) {
          handoff.clearOperation(ctx.operationId);
          throw new Error('POLICY_DENIED');
        }
      };
      await check();
      const approved = await admission.resolve(ctx, source);
      if (!approved) {
        handoff.clearOperation(ctx.operationId);
        throw new Error('POLICY_DENIED');
      }
      const { manifest, client, columns } = approved;
      if (
        manifest.source.id !== source.id ||
        manifest.source.profileId !== ctx.profileId ||
        manifest.source.revision !== source.revision ||
        manifest.source.policyVersion !== source.policyVersion
      ) {
        handoff.clearOperation(ctx.operationId);
        throw new Error('STALE_OPERATION');
      }
      const allows = (id: string) => columns.includes(id) && manifest.columns.some(col => col.id === id);
      if (!allows(args.column) || (args.groupBy && !allows(args.groupBy))) {
        throw new Error('POLICY_DENIED');
      }
      // Generic record filters do not have dataset column semantics. Reject instead of guessing.
      if (args.filters.length) throw new Error('INVALID_INPUT');
      const op = args.operation === 'count' ? 'countNonNull' : args.operation;
      const query = {
        version: 1,
        datasetId: manifest.source.id,
        revision: manifest.source.revision,
        filters: [],
        groups: args.groupBy ? [args.groupBy] : [],
        aggregates: [{ op, column: args.column }],
        order: [],
        limit: 50,
      };
      const rawAnswer = await client.query(ctx, manifest, query);
      await check();
      if (
        !rawAnswer ||
        rawAnswer.manifest.source.id !== source.id ||
        rawAnswer.manifest.source.profileId !== ctx.profileId ||
        rawAnswer.manifest.source.revision !== source.revision ||
        rawAnswer.manifest.source.policyVersion !== source.policyVersion
      ) {
        handoff.clearOperation(ctx.operationId);
        throw new Error('STALE_OPERATION');
      }
      const validated = resultSchema.parse(rawAnswer);
      const compact = toCompactSummary(args.handle, source.revision, validated);
      await check();
      if (!handoff.record(ctx, args.handle, source, validated)) {
        throw new Error('STALE_OPERATION');
      }
      return compact;
    },
  });
}

function normalizeColToken(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function resolveManifestColumn(
  manifest: DatasetManifest,
  token: string,
): DatasetManifest['columns'][number] | null {
  const byId = manifest.columns.find(col => col.id === token);
  if (byId) return byId;
  const exactLabel = manifest.columns.filter(col => col.label === token);
  if (exactLabel.length === 1) return exactLabel[0]!;
  const normalized = normalizeColToken(token);
  if (!normalized) return null;
  const normalizedMatches = manifest.columns.filter(
    col => normalizeColToken(col.label) === normalized,
  );
  return normalizedMatches.length === 1 ? normalizedMatches[0]! : null;
}

/** Default `LocalWorkspace` analytics delegate capturing validated `AnalyticsResult` into `handoff`. */
export function createWorkspaceAnalyticsDelegate(
  host: WorkspaceAnalyticsHost,
  handoff: AnalyticsResultHandoff = new AnalyticsResultHandoff(),
): AnalyticsAgentDelegateWithHandoff {
  return Object.freeze({
    handoff,
    verified: () => host.available(),
    validate: (value: unknown) => compactResultSchema.safeParse(value).success,
    async run(ctx: OperationContext, args: AnalyticsArgs, source: Source, signal: AbortSignal) {
      const check = async () => {
        if (signal.aborted || ctx.signal.aborted || !host.available()) {
          handoff.clearOperation(ctx.operationId);
          throw new Error('MODEL_UNAVAILABLE');
        }
        if (!(await host.current(ctx))) {
          handoff.clearOperation(ctx.operationId);
          throw new Error('STALE_OPERATION');
        }
      };
      await check();
      if (args.filters.length) throw new Error('INVALID_INPUT');
      const manifest = await host.loadManifest(ctx, source.id, source.revision);
      if (
        !manifest ||
        manifest.source.id !== source.id ||
        manifest.source.profileId !== ctx.profileId ||
        manifest.source.revision !== source.revision ||
        manifest.source.policyVersion !== source.policyVersion
      ) {
        handoff.clearOperation(ctx.operationId);
        throw new Error('STALE_OPERATION');
      }
      const resolvedGroup = args.groupBy ? resolveManifestColumn(manifest, args.groupBy) : null;
      if (args.groupBy && !resolvedGroup) {
        throw new Error('INVALID_INPUT');
      }
      const resolvedCol = resolveManifestColumn(manifest, args.column);
      const isRowCountAlias =
        args.operation === 'count' &&
        !resolvedCol &&
        ['rows', 'row_count', 'countrows', 'all'].includes(args.column.toLowerCase());
      if (!resolvedCol && !isRowCountAlias) {
        throw new Error('INVALID_INPUT');
      }
      if (
        (args.operation === 'sum' || args.operation === 'avg') &&
        (!resolvedCol || (resolvedCol.type !== 'integer' && resolvedCol.type !== 'decimal'))
      ) {
        throw new Error('INVALID_INPUT');
      }
      const aggregateSpec =
        args.operation === 'count'
          ? resolvedCol
            ? { op: 'countNonNull' as const, column: resolvedCol.id }
            : { op: 'countRows' as const }
          : { op: args.operation, column: resolvedCol!.id };
      const rawAnswer = await host.queryDataset(ctx, manifest, {
        version: 1,
        datasetId: source.id,
        revision: source.revision,
        filters: [],
        groups: resolvedGroup ? [resolvedGroup.id] : [],
        aggregates: [aggregateSpec],
        order: [],
        limit: 50,
      });
      await check();
      if (
        !rawAnswer ||
        rawAnswer.manifest.source.id !== source.id ||
        rawAnswer.manifest.source.profileId !== ctx.profileId ||
        rawAnswer.manifest.source.revision !== source.revision ||
        rawAnswer.manifest.source.policyVersion !== source.policyVersion
      ) {
        handoff.clearOperation(ctx.operationId);
        throw new Error('STALE_OPERATION');
      }
      const validated = resultSchema.parse(rawAnswer);
      const compact = toCompactSummary(args.handle, source.revision, validated);
      await check();
      if (!handoff.record(ctx, args.handle, source, validated)) {
        throw new Error('STALE_OPERATION');
      }
      return compact;
    },
  });
}
