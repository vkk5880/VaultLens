// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OperationContext } from '../../src/core/contracts/runtime';
import type { Source } from '../../src/core/contracts/domain';
import { createWorkspaceRelease } from '../../src/core/knowledge/workspace-release';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { KnowledgeDb } from '../../src/core/storage/db';
import { threadSchema } from '../../src/core/storage/schema';
import { bumpEpoch, readEpoch } from '../../src/core/storage/transactions';
import {
  AnalyticsResultHandoff,
  analyticsAgentDelegate,
} from '../../src/core/tools/analytics-agent-adapter';
import type { AnalyticsResult } from '../../src/core/tools/analytics-result';
import type { AnalyticsClient } from '../../src/core/knowledge/analytics-client';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';

interface FakeModelBehavior {
  onRun?:
    | ((prompt: unknown, constraint?: unknown) => Promise<{
        text: string;
        observed: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
        finish: string;
        blocked: boolean;
        elapsedMs: number;
      }>)
    | undefined;
  onStream?:
    | ((
        prompt: string,
        onChunk: (chunk: string) => void | Promise<void>,
      ) => Promise<{
        text: string;
        observed: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
        finish: string;
        blocked: boolean;
        elapsedMs: number;
      }>)
    | undefined;
}

const modelBehavior: FakeModelBehavior = {};

vi.mock('../../src/core/ai/adapters/device', () => {
  class FakeDeviceAdapter {
    state: 'unavailable' | 'downloadable' | 'ready' = 'downloadable';
    private readonly constraint: unknown;

    constructor(
      _ai: unknown,
      _authority: unknown,
      options?: { promptOptions?: { responseConstraint?: unknown } },
    ) {
      this.constraint = options?.promptOptions?.responseConstraint;
    }

    async prepare(_signal: AbortSignal, progress: (n: number) => void) {
      progress(1);
      this.state = 'ready';
    }

    async run(_ctx: OperationContext, prompt: unknown) {
      if (!modelBehavior.onRun) {
        return { text: 'ok', observed: 'ON_DEVICE' as const, finish: 'STOP', blocked: false, elapsedMs: 5 };
      }
      return modelBehavior.onRun(prompt, this.constraint);
    }

    async stream(
      _ctx: OperationContext,
      prompt: string,
      _signal: AbortSignal,
      _timeout: number,
      onChunk: (chunk: string) => void | Promise<void>,
    ) {
      if (!modelBehavior.onStream) {
        await onChunk('Plain answer');
        return {
          text: 'Plain answer',
          observed: 'ON_DEVICE' as const,
          finish: 'STOP',
          blocked: false,
          elapsedMs: 5,
        };
      }
      return modelBehavior.onStream(prompt, onChunk);
    }

    invalidate() {
      this.state = 'unavailable';
    }
  }

  return {
    openDeviceAI: () => ({ ai: {}, dispose: async () => {} }),
    DeviceAdapter: FakeDeviceAdapter,
    deviceConstraints: {
      plan: { kind: 'plan' },
      assessment: { kind: 'assessment' },
      rewrite: { kind: 'rewrite' },
      enum: { kind: 'enum' },
    },
  };
});

function stubNavigatorEnvironment() {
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
            if (prop === 'userActivation') return { isActive: true };
            const value = Reflect.get(target, prop, target);
            return typeof value === 'function' ? value.bind(target) : value;
          },
          has(target, prop) {
            return prop === 'locks' || prop === 'userActivation' || Reflect.has(target, prop);
          },
        })
      : { locks, userActivation: { isActive: true } },
  );
}

async function seedViaWorkspace(workspace: LocalWorkspace): Promise<{
  datasetId: string;
  noteId: string;
  manifest: DatasetManifest;
  analyticsResult: AnalyticsResult;
  threadId: string;
}> {
  const attachmentId = crypto.randomUUID();
  const datasetReceipt = await workspace.capture({
    kind: 'dataset',
    title: 'Q1 Spend Dataset',
    tags: ['finance'],
    fields: { text: 'Spend CSV rows by department', attachmentId, rows: 48 },
  });
  const noteReceipt = await workspace.capture({
    kind: 'note',
    title: 'Budget Policy Note',
    tags: ['finance'],
    fields: { text: 'Departmental budgets require quarterly sign-off above 1000 USD.' },
  });
  const threadReceipt = await workspace.newChat('Finance Analysis');
  const datasetId = datasetReceipt.receipt.id;
  const noteId = noteReceipt.receipt.id;
  const profileId = datasetReceipt.receipt.profileId;

  const datasetSource: Source = {
    id: datasetId,
    profileId,
    revision: 1,
    policyVersion: 1,
  };
  const manifest: DatasetManifest = {
    version: 1,
    source: datasetSource,
    hash: 'a'.repeat(64),
    locale: 'canonical',
    timezone: 'UTC',
    encoding: 'utf-8',
    delimiter: ',',
    rowCount: 48,
    rejected: [],
    partial: false,
    nullCounts: [0, 0],
    columns: [
      { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
      { id: 'c2', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
    ],
  };
  const analyticsResult: AnalyticsResult = {
    version: 1,
    manifest,
    query: {
      version: 1,
      datasetId,
      revision: 1,
      filters: [],
      groups: ['c1'],
      aggregates: [{ op: 'sum', column: 'c2' }],
      order: [],
      limit: 50,
    },
    filteredRows: '48',
    groupCount: '2',
    truncated: false,
    rows: [
      {
        groups: ['Engineering'],
        aggregates: [{ value: '1234.56', denominator: '30' }],
        filteredRows: '48',
      },
      {
        groups: ['Design'],
        aggregates: [{ value: '456.78', denominator: '18' }],
        filteredRows: '48',
      },
    ],
  };

  await new Promise(resolve => setTimeout(resolve, 20));
  return {
    datasetId,
    noteId,
    manifest,
    analyticsResult,
    threadId: threadReceipt.id,
  };
}

async function openReadyWorkspace(analyticsDelegate: ReturnType<typeof analyticsAgentDelegate>) {
  const baseRelease = createWorkspaceRelease({});
  const workspace = await LocalWorkspace.open(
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
          config: {
            state: 'configured',
            config: {
              projectId: 'vaultlens-local-test',
              apiKey: 'test-key',
              appId: '1:123:web:abc',
              authDomain: 'localhost',
            },
          },
          preparedOffline: () => true,
          current: () => true,
          structured: () => true,
        },
        analytics: analyticsDelegate,
        contextChars: 8192,
        deletionVerified: () => false,
      },
    },
  );
  await workspace.prepareAI(new AbortController().signal, () => {});
  return workspace;
}

describe('UI-19.06 local answer integration', () => {
  beforeEach(() => {
    stubNavigatorEnvironment();
    modelBehavior.onRun = undefined;
    modelBehavior.onStream = undefined;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    const db = new KnowledgeDb();
    await db.delete();
  });

  it('attaches verified ON_DEVICE blocks atomically on tool-backed local answers and clears handoff', async () => {
    const handoff = new AnalyticsResultHandoff();
    let capturedOpId = '';
    let datasetIdRef = '';
    let manifestRef!: DatasetManifest;
    let analyticsResultRef!: AnalyticsResult;
    const delegate = analyticsAgentDelegate(
      {
        verified: () => true,
        current: async () => true,
        resolve: async (ctx, source) => {
          capturedOpId = ctx.operationId;
          if (source.id !== datasetIdRef) return null;
          return {
            manifest: manifestRef,
            columns: ['c1', 'c2'],
            client: {
              query: async () => analyticsResultRef,
            } as unknown as AnalyticsClient,
          };
        },
      },
      handoff,
    );

    const workspace = await openReadyWorkspace(delegate);
    try {
      const seeded = await seedViaWorkspace(workspace);
      datasetIdRef = seeded.datasetId;
      manifestRef = seeded.manifest;
      analyticsResultRef = seeded.analyticsResult;
      const { datasetId, noteId, threadId } = seeded;
      let step = 0;
      let datasetHandle = '';
      let noteHandle = '';

      modelBehavior.onRun = async (prompt, constraint) => {
        const kind = (constraint as { kind?: string } | undefined)?.kind;
        if (kind === 'assessment') {
          return {
            text: JSON.stringify({
              intent: 'calculate',
              searchTerms: ['Q1 Spend'],
              filters: [],
              needsCurrentInfo: false,
              needsTool: true,
              sensitivity: 'private',
              language: 'en',
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        const parsedPrompt = JSON.parse(String(prompt)) as {
          evidence?: Array<{ status: string; value?: { rows?: Array<{ handle: string; title: string }> } }>;
        };
        step++;
        if (step === 1) {
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'search_memory',
              argsJson: JSON.stringify({ query: 'Spend', limit: 5 }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        if (step === 2) {
          const rows = parsedPrompt.evidence?.[0]?.value?.rows ?? [];
          datasetHandle = rows.find(r => r.title === 'Q1 Spend Dataset')?.handle ?? '';
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'search_memory',
              argsJson: JSON.stringify({ query: 'Budget', limit: 5 }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        if (step === 3) {
          const rows = parsedPrompt.evidence?.[1]?.value?.rows ?? [];
          noteHandle = rows.find(r => r.title === 'Budget Policy Note')?.handle ?? '';
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'aggregate_dataset',
              argsJson: JSON.stringify({
                handle: datasetHandle,
                operation: 'sum',
                column: 'c2',
                groupBy: 'c1',
                filters: [],
              }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        const answerText = [
          'Engineering spent 1234.56 USD and Design spent 456.78 USD.',
          '```vaultlens-blocks',
          JSON.stringify({
            version: 1,
            blocks: [
              {
                version: 1,
                kind: 'chart',
                title: 'Spend by Department',
                chartKind: 'bar',
                toolHandle: datasetHandle,
              },
              {
                version: 1,
                kind: 'reference-preview',
                citationHandle: noteHandle,
              },
            ],
          }),
          '```',
        ].join('\n');
        return {
          text: answerText,
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 5,
        };
      };

      // Note: modelBehavior.onRun returns finish JSON on step 3
      const baseRun = modelBehavior.onRun;
      modelBehavior.onRun = async (prompt, constraint) => {
        const res = await baseRun(prompt, constraint);
        const kind = (constraint as { kind?: string } | undefined)?.kind;
        if (kind === 'plan' && step >= 4) {
          return {
            ...res,
            text: JSON.stringify({
              action: 'finish',
              answer: res.text,
              citations: [datasetHandle, noteHandle],
            }),
          };
        }
        return res;
      };

      const answer = await workspace.answerChat(
        threadId,
        1,
        'Summarize Q1 spend by department',
        new AbortController().signal,
        true,
      );

      expect(answer.blocks?.map(b => b.kind)).toEqual([
        'chart',
        'reference-preview',
        'metric-strip',
      ]);
      expect(answer.blocks).toHaveLength(3);
      expect(answer.blocks?.[0]).toMatchObject({
        kind: 'chart',
        observed: 'ON_DEVICE',
        grounding: 'exact-computed',
      });
      if (answer.blocks?.[0]?.kind === 'chart') {
        expect(answer.blocks[0].series[0]?.points.map(p => p.value)).toEqual(['1234.56', '456.78']);
      }
      expect(answer.blocks?.[1]).toMatchObject({
        kind: 'reference-preview',
        observed: 'ON_DEVICE',
        grounding: 'cited-source',
        source: { id: noteId },
      });
      expect(answer.blocks?.[2]).toMatchObject({
        kind: 'metric-strip',
        observed: 'ON_DEVICE',
      });

      const persisted = await workspace.read(threadId);
      const turns = threadSchema.parse(persisted?.payload.fields).turns;
      expect(turns).toHaveLength(2);
      expect(turns[1]?.blocks).toEqual(answer.blocks);
      expect(persisted?.metadata.lineage.some(s => s.id === datasetId)).toBe(true);
      expect(persisted?.metadata.lineage.some(s => s.id === noteId)).toBe(true);

      // Operation handoff was consumed and cleared
      expect(capturedOpId).not.toBe('');
      expect(workspace.readAnalyticsHandoff(capturedOpId, datasetHandle, 1)).toBeNull();
      expect(handoff.listOperation(capturedOpId).size).toBe(0);
    } finally {
      workspace.close();
    }
  });

  it('keeps streaming purely text-based, supports plain-text without proposals, and feeds only turn.text into subsequent history', async () => {
    const delegate = analyticsAgentDelegate({
      verified: () => false,
      current: async () => false,
      resolve: async () => null,
    });
    const workspace = await openReadyWorkspace(delegate);
    try {
      const { id: threadId } = await workspace.newChat('Finance Analysis');
      await new Promise(resolve => setTimeout(resolve, 20));
      const streamedChunks: string[] = [];
      const seenPrompts: string[] = [];

      modelBehavior.onStream = async (prompt, onChunk) => {
        seenPrompts.push(prompt);
        const fullText = [
          'Here is the workflow.',
          '```mermaid',
          'flowchart TD',
          '  A["Draft"] --> B["Verify"]',
          '```',
        ].join('\n');
        await onChunk('Here is the workflow.\n');
        await onChunk('```mermaid\nflowchart TD\n  A["Draft"] --> B["Verify"]\n```');
        return {
          text: fullText,
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 10,
        };
      };

      const firstAnswer = await workspace.answerChat(
        threadId,
        1,
        'Show workflow',
        new AbortController().signal,
        false,
        chunk => streamedChunks.push(chunk),
      );
      expect(streamedChunks.join('')).toContain('```mermaid');
      expect(firstAnswer.blocks).toHaveLength(1);
      expect(firstAnswer.blocks?.[0]).toMatchObject({
        kind: 'diagram',
        observed: 'ON_DEVICE',
        grounding: 'illustrative',
      });

      // Second turn: plain-text without proposals + verify keptTurns history contains text ONLY
      modelBehavior.onRun = async prompt => {
        seenPrompts.push(String(prompt));
        return {
          text: 'Plain follow-up answer.',
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 5,
        };
      };

      const secondAnswer = await workspace.answerChat(
        threadId,
        2,
        'Explain step B',
        new AbortController().signal,
        false,
      );
      expect(secondAnswer.blocks).toBeUndefined();
      expect(seenPrompts[1]).toBeDefined();
      const parsedSecondPrompt = JSON.parse(seenPrompts[1]!) as {
        history: Array<Record<string, unknown>>;
      };
      expect(parsedSecondPrompt.history).toHaveLength(2);
      for (const entry of parsedSecondPrompt.history) {
        expect(Object.keys(entry).sort()).toEqual(['role', 'text']);
        expect('blocks' in entry).toBe(false);
      }

      const persisted = await workspace.read(threadId);
      const turns = threadSchema.parse(persisted?.payload.fields).turns;
      expect(turns).toHaveLength(4);
      expect(turns[1]?.blocks).toHaveLength(1);
      expect(turns[3]?.blocks).toBeUndefined();
    } finally {
      workspace.close();
    }
  });

  it('clears handoff without committing rich blocks on abort, epoch advance, or MutationPreview turns', async () => {
    const handoff = new AnalyticsResultHandoff();
    let lastOpId = '';
    let datasetIdRef = '';
    let manifestRef!: DatasetManifest;
    let analyticsResultRef!: AnalyticsResult;
    const delegate = analyticsAgentDelegate(
      {
        verified: () => true,
        current: async () => true,
        resolve: async (ctx, source) => {
          lastOpId = ctx.operationId;
          return source.id === datasetIdRef
            ? {
                manifest: manifestRef,
                columns: ['c1', 'c2'],
                client: {
                  query: async () => analyticsResultRef,
                } as unknown as AnalyticsClient,
              }
            : null;
        },
      },
      handoff,
    );

    const workspace = await openReadyWorkspace(delegate);
    try {
      const seeded = await seedViaWorkspace(workspace);
      datasetIdRef = seeded.datasetId;
      manifestRef = seeded.manifest;
      analyticsResultRef = seeded.analyticsResult;
      const { threadId } = seeded;
      // 1. MutationPreview turn clears handoff and does not commit or attach blocks
      let step = 0;
      let handle = '';
      modelBehavior.onRun = async (prompt, constraint) => {
        const kind = (constraint as { kind?: string } | undefined)?.kind;
        if (kind === 'assessment') {
          return {
            text: JSON.stringify({
              intent: 'extract',
              searchTerms: ['Q1'],
              filters: [],
              needsCurrentInfo: false,
              needsTool: true,
              sensitivity: 'private',
              language: 'en',
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        const parsedPrompt = JSON.parse(String(prompt)) as {
          evidence?: Array<{ value?: { rows?: Array<{ handle: string }> } }>;
        };
        step++;
        if (step === 1) {
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'search_memory',
              argsJson: JSON.stringify({ query: 'Q1 Spend', limit: 5 }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        if (step === 2) {
          handle = parsedPrompt.evidence?.[0]?.value?.rows?.[0]?.handle ?? '';
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'aggregate_dataset',
              argsJson: JSON.stringify({
                handle,
                operation: 'sum',
                column: 'c2',
                groupBy: 'c1',
                filters: [],
              }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        if (step === 3) {
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'propose_save',
              argsJson: JSON.stringify({
                title: 'Spend Summary',
                text: 'Engineering spent 1234.56 USD.',
              }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        return {
          text: JSON.stringify({
            action: 'finish',
            answer: [
              'Ready to save summary.',
              '```vaultlens-blocks',
              JSON.stringify({
                version: 1,
                blocks: [
                  {
                    version: 1,
                    kind: 'chart',
                    title: 'Spend',
                    chartKind: 'bar',
                    toolHandle: handle,
                  },
                ],
              }),
              '```',
            ].join('\n'),
            citations: [handle],
          }),
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 5,
        };
      };

      const mutationAnswer = await workspace.answerChat(
        threadId,
        1,
        'Compute spend and propose a note',
        new AbortController().signal,
        true,
      );
      expect(mutationAnswer.proposal).not.toBeNull();
      expect(mutationAnswer.blocks).toBeUndefined();
      expect(lastOpId).not.toBe('');
      expect(workspace.readAnalyticsHandoff(lastOpId, handle, 1)).toBeNull();
      expect(handoff.listOperation(lastOpId).size).toBe(0);
      const afterProposal = await workspace.read(threadId);
      expect(afterProposal?.metadata.revision).toBe(1);
      expect(threadSchema.parse(afterProposal?.payload.fields).turns).toHaveLength(0);

      // Cancel review before testing stale epoch / abort
      workspace.cancelAI();

      // 2. Stale epoch advance during model execution drops commit & clears handoff
      step = 0;
      const controller = new AbortController();
      modelBehavior.onRun = async (prompt, constraint) => {
        const kind = (constraint as { kind?: string } | undefined)?.kind;
        if (kind === 'assessment') {
          return {
            text: JSON.stringify({
              intent: 'calculate',
              searchTerms: ['Q1'],
              filters: [],
              needsCurrentInfo: false,
              needsTool: true,
              sensitivity: 'private',
              language: 'en',
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        const parsedPrompt = JSON.parse(String(prompt)) as {
          evidence?: Array<{ value?: { rows?: Array<{ handle: string }> } }>;
        };
        step++;
        if (step === 1) {
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'search_memory',
              argsJson: JSON.stringify({ query: 'Q1 Spend', limit: 5 }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        if (step === 2) {
          handle = parsedPrompt.evidence?.[0]?.value?.rows?.[0]?.handle ?? '';
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'aggregate_dataset',
              argsJson: JSON.stringify({
                handle,
                operation: 'sum',
                column: 'c2',
                groupBy: 'c1',
                filters: [],
              }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        // Advance policyEpoch mid-run!
        const epochDb = new KnowledgeDb();
        await epochDb.open();
        try {
          const cur = await readEpoch(epochDb);
          await bumpEpoch(epochDb, cur);
        } finally {
          epochDb.close();
        }
        return {
          text: JSON.stringify({
            action: 'finish',
            answer: 'Should not commit',
            citations: [handle],
          }),
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 5,
        };
      };

      await expect(
        workspace.answerChat(threadId, 1, 'Stale run', controller.signal, true),
      ).rejects.toThrow();
      expect(workspace.readAnalyticsHandoff(lastOpId, handle, 1)).toBeNull();
      expect(handoff.listOperation(lastOpId).size).toBe(0);
      const afterStale = await workspace.read(threadId);
      expect(afterStale?.metadata.revision).toBe(1);

      // 3. Aborted signal mid-run drops commit & clears handoff
      step = 0;
      const abortController = new AbortController();
      modelBehavior.onRun = async (prompt, constraint) => {
        const kind = (constraint as { kind?: string } | undefined)?.kind;
        if (kind === 'assessment') {
          return {
            text: JSON.stringify({
              intent: 'calculate',
              searchTerms: ['Q1'],
              filters: [],
              needsCurrentInfo: false,
              needsTool: true,
              sensitivity: 'private',
              language: 'en',
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        const parsedPrompt = JSON.parse(String(prompt)) as {
          evidence?: Array<{ value?: { rows?: Array<{ handle: string }> } }>;
        };
        step++;
        if (step === 1) {
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'search_memory',
              argsJson: JSON.stringify({ query: 'Q1 Spend', limit: 5 }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        if (step === 2) {
          handle = parsedPrompt.evidence?.[0]?.value?.rows?.[0]?.handle ?? '';
          return {
            text: JSON.stringify({
              action: 'tool',
              tool: 'aggregate_dataset',
              argsJson: JSON.stringify({
                handle,
                operation: 'sum',
                column: 'c2',
                groupBy: 'c1',
                filters: [],
              }),
            }),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 5,
          };
        }
        abortController.abort();
        return {
          text: JSON.stringify({
            action: 'finish',
            answer: 'Aborted run',
            citations: [handle],
          }),
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 5,
        };
      };
      await expect(
        workspace.answerChat(threadId, 1, 'Aborted run', abortController.signal, true),
      ).rejects.toThrow();
      expect(workspace.readAnalyticsHandoff(lastOpId, handle, 1)).toBeNull();
      expect(handoff.listOperation(lastOpId).size).toBe(0);
      const afterAbort = await workspace.read(threadId);
      expect(afterAbort?.metadata.revision).toBe(1);
    } finally {
      workspace.close();
    }
  });
});
