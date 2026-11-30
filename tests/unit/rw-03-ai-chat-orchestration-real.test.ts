// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransportAdapter } from '../../src/core/policy/egress';
import type { FirebaseOnlineController } from '../../src/firebase/online-controller';
import { KnowledgeDb, openKnowledgeDb } from '../../src/core/storage/db';
import { readEpoch } from '../../src/core/storage/transactions';
import { createOperation } from '../../src/core/contracts/runtime';
import { PrivacyRuntime } from '../../src/core/policy/host-runtime';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { createThread } from '../../src/core/knowledge/chats';
import { LocalWorkspace, createWorkspaceRelease } from '../../src/core/knowledge/local-workspace';
import { authorizeResolved } from '../../src/core/policy/engine';
import { CloudWorkspace, type CloudModelRelease } from '../../src/core/ai/cloud-workspace';
import { QuotaCircuit } from '../../src/core/ai/retry';
import { executionTrace } from '../../src/core/ai/execution-trace';
import { decideRoute } from '../../src/core/ai/route-policy';
import { effectiveConfig } from '../../src/core/policy/config-snapshot';
import { publicQuestion, redactSensitiveText } from '../../src/core/ai/redaction';
import { localAssessmentSchema } from '../../src/core/ai/local-assessment';
import { AnalyticsResultHandoff, analyticsAgentDelegate } from '../../src/core/tools/analytics-agent-adapter';
import type { AnalyticsClient } from '../../src/core/knowledge/analytics-client';
import type { DatasetManifest } from '../../src/core/knowledge/dataset';
import type { Source } from '../../src/core/contracts/domain';

const mockDeviceState = {
  onRun: undefined as
    | ((prompt: unknown, constraint?: unknown) => Promise<{
        text: string;
        observed: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
        finish: string;
        blocked: boolean;
        elapsedMs: number;
      }>)
    | undefined,
  onStream: undefined as
    | ((prompt: string, onChunk: (chunk: string) => void | Promise<void>) => Promise<{
        text: string;
        observed: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
        finish: string;
        blocked: boolean;
        elapsedMs: number;
      }>)
    | undefined,
};

vi.mock('../../src/core/ai/adapters/device', () => {
  class FakeDeviceAdapter {
    state: 'unavailable' | 'downloadable' | 'ready' = 'downloadable';
    private readonly constraint: unknown;

    constructor(_ai: unknown, _authority: unknown, options?: { promptOptions?: { responseConstraint?: unknown } }) {
      this.constraint = options?.promptOptions?.responseConstraint;
    }

    async prepare(_signal: AbortSignal, progress: (n: number) => void) {
      progress(1);
      this.state = 'ready';
    }

    async run(_ctx: unknown, prompt: unknown) {
      if (mockDeviceState.onRun) return mockDeviceState.onRun(prompt, this.constraint);
      return { text: 'Prompt API answer.', observed: 'ON_DEVICE' as const, finish: 'STOP', blocked: false, elapsedMs: 5 };
    }

    async stream(_ctx: unknown, prompt: string, _signal: AbortSignal, _timeout: number, onChunk: (c: string) => void | Promise<void>) {
      if (mockDeviceState.onStream) return mockDeviceState.onStream(prompt, onChunk);
      await onChunk('Streamed answer.');
      return { text: 'Streamed answer.', observed: 'ON_DEVICE' as const, finish: 'STOP', blocked: false, elapsedMs: 5 };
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

function stubBrowserGlobals() {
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
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}

describe('RW-03 AI chat orchestration real-life verification', () => {
  beforeEach(() => {
    stubBrowserGlobals();
    mockDeviceState.onRun = undefined;
    mockDeviceState.onStream = undefined;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    const db = new KnowledgeDb();
    await db.delete();
  });

  it('redacts emails, phones, SSNs, card numbers, API keys, JWTs, and secrets accurately before cloud preview', () => {
    const raw =
      'Email alice@example.com, phone +1 (415) 555-0199, SSN 123-45-6789, card 4532-0151-1283-0366, ' +
      'Firebase key AIzaSyD1234567890abcdefghij, OpenAI sk-proj-abcdefghijklmnop1234, ' +
      'secret: topsecret123, JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.sig123456789';

    expect(publicQuestion('What is AIzaSyD1234567890abcdefghij?', [])).toBe(false);
    expect(publicQuestion('Check 4532-0151-1283-0366', [])).toBe(false);
    expect(publicQuestion('My SSN is 123-45-6789', [])).toBe(false);
    expect(publicQuestion('secret: mypassword', [])).toBe(false);

    const { redacted, findings, changed } = redactSensitiveText(raw, ['Acme Corp']);
    expect(changed).toBe(true);
    expect(findings).toEqual(expect.arrayContaining(['email', 'ssn', 'card', 'secret', 'phone']));
    expect(redacted).not.toContain('alice@example.com');
    expect(redacted).not.toContain('123-45-6789');
    expect(redacted).not.toContain('4532-0151-1283-0366');
    expect(redacted).not.toContain('AIzaSyD1234567890abcdefghij');
    expect(redacted).not.toContain('sk-proj-abcdefghijklmnop1234');
    expect(redacted).not.toContain('topsecret123');
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(publicQuestion(redacted, ['Acme Corp'])).toBe(true);
  });

  it('records sanitized human-readable execution trace steps and accepts flexible localAssessmentSchema', () => {
    const trace = executionTrace({
      requested: 'auto',
      effective: 'ONLY_ON_DEVICE',
      observed: 'ON_DEVICE',
      elapsedMs: 42,
      synthesis: false,
      routeReason: 'On-device chat with workspace retrieval',
      steps: ['Verified device-only epoch\n', 'Retrieved 2 workspace records', 'Attached grounded reference-preview blocks'],
    });
    expect(trace.routeReason).toBe('On-device chat with workspace retrieval');
    expect(trace.steps).toEqual([
      'Verified device-only epoch',
      'Retrieved 2 workspace records',
      'Attached grounded reference-preview blocks',
    ]);

    expect(
      localAssessmentSchema.safeParse({
        intent: 'retrieve',
        searchTerms: ['budget'],
        filters: [],
        needsCurrentInfo: false,
        needsTool: true,
        sensitivity: 'private',
      }).success,
    ).toBe(true);

    const cfgDisabled = effectiveConfig(null, 'proj', 1000, { models: [], cloud: false, search: false, urlContext: false, live: false, sync: false }, false, false);
    expect(
      decideRoute({
        mode: 'sanitize-cloud',
        kind: 'text',
        strict: false,
        chatLocalOnly: false,
        publicEligible: false,
        exactApproval: false,
        fallbackVerified: false,
        config: cfgDisabled,
        ready: () => false,
      }),
    ).toMatchObject({ effective: null, next: 'blocked', reason: 'cloud-unavailable' });
  });

  it('runs local extractive synthesis with citations and reference-preview blocks even when Prompt API is unavailable', async () => {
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
            config: { state: 'disabled', reason: 'INVALID_CONFIG' },
            preparedOffline: () => false,
            current: () => false,
            structured: () => false,
          },
          contextChars: 8192,
          deletionVerified: () => true,
        },
      },
    );
    try {
      const noteReceipt = await workspace.capture({
        kind: 'note',
        title: 'Vendor Renewal Note',
        tags: ['legal'],
        fields: { text: 'The Acme SaaS contract renews on May 1 with a 30-day notice window.' },
      });
      const thread = await workspace.newChat('Local QA');
      await new Promise(resolve => setTimeout(resolve, 20));

      const chunks: string[] = [];
      const answer = await workspace.answerChat(
        thread.id,
        thread.revision,
        'When does the Acme vendor contract renew?',
        new AbortController().signal,
        false,
        chunk => chunks.push(chunk),
      );

      expect(answer.inference).toBe(false);
      expect(answer.partial).toBe(false);
      expect(answer.text).toContain('Vendor Renewal Note');
      expect(answer.text).toContain('May 1');
      expect(chunks.join('')).toBe(answer.text);
      expect(answer.evidence.some(s => s.id === noteReceipt.receipt.id)).toBe(true);
      expect(answer.blocks).toHaveLength(1);
      expect(answer.blocks?.[0]).toMatchObject({
        kind: 'reference-preview',
        grounding: 'cited-source',
        observed: 'ON_DEVICE',
        title: 'Vendor Renewal Note',
      });
      expect(answer.trace?.steps?.length).toBeGreaterThan(0);
    } finally {
      workspace.close();
    }
  });

  it('retrieves workspace notes in Prompt API chat (useTools=false) and auto-attaches analytics/citation blocks when useTools=true omits fences', async () => {
    const handoff = new AnalyticsResultHandoff();
    let datasetIdRef = '';
    let manifestRef!: DatasetManifest;
    const delegate = analyticsAgentDelegate(
      {
        verified: () => true,
        current: async () => true,
        resolve: async (_ctx, src) =>
          src.id === datasetIdRef
            ? {
                manifest: manifestRef,
                columns: ['c1', 'c2'],
                client: {
                  query: async (_c: unknown, m: DatasetManifest, query: unknown) => ({
                    version: 1,
                    manifest: m,
                    query,
                    filteredRows: '10',
                    groupCount: '2',
                    truncated: false,
                    rows: [
                      { groups: ['Engineering'], aggregates: [{ value: '500.00', denominator: '6' }], filteredRows: '6' },
                      { groups: ['Sales'], aggregates: [{ value: '250.00', denominator: '4' }], filteredRows: '4' },
                    ],
                  }),
                } as unknown as AnalyticsClient,
              }
            : null,
      },
      handoff,
    );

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
              config: { projectId: 'vaultlens-local-test', apiKey: 'test-key', appId: '1:1:web:1', authDomain: 'localhost' },
            },
            preparedOffline: () => true,
            current: () => true,
            structured: () => true,
          },
          analytics: delegate,
          contextChars: 8192,
          deletionVerified: () => true,
        },
      },
    );

    try {
      await workspace.prepareAI(new AbortController().signal, () => {});
      const note = await workspace.capture({
        kind: 'note',
        title: 'Travel Policy',
        tags: ['finance'],
        fields: { text: 'Daily meal allowance is 75 USD.' },
      });
      const ds = await workspace.capture({
        kind: 'dataset',
        title: 'Q4 Spend Sheet',
        tags: ['finance'],
        fields: { text: 'Q4 departmental spend dataset', attachmentId: crypto.randomUUID(), rows: 10 },
      });
      datasetIdRef = ds.receipt.id;
      const dsSource: Source = { id: ds.receipt.id, profileId: ds.receipt.profileId, revision: 1, policyVersion: 1 };
      manifestRef = {
        version: 1,
        source: dsSource,
        hash: 'a'.repeat(64),
        locale: 'canonical',
        timezone: 'UTC',
        encoding: 'utf-8',
        delimiter: ',',
        rowCount: 10,
        rejected: [],
        partial: false,
        nullCounts: [0, 0],
        columns: [
          { id: 'c1', label: 'Department', type: 'string', scale: 0, unit: null, currency: null },
          { id: 'c2', label: 'Spend', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
        ],
      };

      const thread = await workspace.newChat('Grounded Chat');
      await new Promise(resolve => setTimeout(resolve, 20));
      let seenPrompt = '';
      mockDeviceState.onRun = async prompt => {
        seenPrompt = String(prompt);
        return { text: 'The daily meal allowance is 75 USD.', observed: 'ON_DEVICE', finish: 'STOP', blocked: false, elapsedMs: 6 };
      };

      // 1. Plain local chat (useTools=false) retrieves Travel Policy note automatically
      const plainAnswer = await workspace.answerChat(thread.id, thread.revision, 'What is the daily meal allowance?', new AbortController().signal, false);
      expect(seenPrompt).toContain('Travel Policy');
      expect(plainAnswer.inference).toBe(false);
      expect(plainAnswer.evidence.some(e => e.id === note.receipt.id)).toBe(true);
      expect(plainAnswer.blocks?.[0]).toMatchObject({ kind: 'reference-preview', grounding: 'cited-source', title: 'Travel Policy' });

      // 2. Tool-backed chat (useTools=true) without vaultlens-blocks auto-attaches analytics table & chart
      let step = 0;
      let dsHandle = '';
      mockDeviceState.onRun = async (prompt, constraint) => {
        const kind = (constraint as { kind?: string } | undefined)?.kind;
        if (kind === 'assessment') {
          return { text: '{"intent":"calculate","searchTerms":["Q4 Spend"],"filters":[],"needsCurrentInfo":false,"needsTool":true,"sensitivity":"private"}', observed: 'ON_DEVICE', finish: 'STOP', blocked: false, elapsedMs: 3 };
        }
        step++;
        if (step === 1) {
          return { text: JSON.stringify({ action: 'tool', tool: 'search_memory', argsJson: JSON.stringify({ query: 'Q4 Spend', limit: 5 }) }), observed: 'ON_DEVICE', finish: 'STOP', blocked: false, elapsedMs: 4 };
        }
        if (step === 2) {
          const parsed = JSON.parse(String(prompt)) as { evidence: Array<{ value: { rows: Array<{ handle: string }> } }> };
          dsHandle = parsed.evidence[0]!.value.rows[0]!.handle;
          return { text: JSON.stringify({ action: 'tool', tool: 'aggregate_dataset', argsJson: JSON.stringify({ handle: dsHandle, column: 'c2', operation: 'sum', groupBy: 'c1', filters: [] }) }), observed: 'ON_DEVICE', finish: 'STOP', blocked: false, elapsedMs: 4 };
        }
        return { text: JSON.stringify({ action: 'finish', answer: 'Engineering spent 500.00 USD and Sales spent 250.00 USD.', citations: [dsHandle] }), observed: 'ON_DEVICE', finish: 'STOP', blocked: false, elapsedMs: 4 };
      };

      const persistedThread = await workspace.read(thread.id);
      const toolAnswer = await workspace.answerChat(thread.id, persistedThread!.metadata.revision, 'Break down Q4 spend by department', new AbortController().signal, true);
      expect(toolAnswer.partial).toBe(false);
      expect(toolAnswer.blocks?.map(b => b.kind)).toEqual(['table', 'chart', 'metric-strip']);
      expect(toolAnswer.blocks?.[0]).toMatchObject({ kind: 'table', grounding: 'exact-computed', observed: 'ON_DEVICE' });
      expect(toolAnswer.blocks?.[1]).toMatchObject({ kind: 'chart', grounding: 'exact-computed', observed: 'ON_DEVICE' });
      expect(toolAnswer.blocks?.[2]).toMatchObject({ kind: 'metric-strip', observed: 'ON_DEVICE' });
    } finally {
      workspace.close();
    }
  });

  it('allows CloudWorkspace preparation without cached Remote Config snapshot and pre-redacts sanitize-cloud locally', async () => {
    const db = await openKnowledgeDb(() => {});
    const profileId = crypto.randomUUID();
    const epoch = await readEpoch(db);
    const captureCtx = createOperation({ operationId: crypto.randomUUID(), profileId, policyEpoch: epoch, configVersion: 1, capabilityVersion: 1, purpose: 'capture' }, 10_000, new AbortController().signal);
    const repo = new KnowledgeRepository(db, {
      current: c => c === captureCtx,
      allows: (c, m, _op, effective) =>
        c === captureCtx &&
        authorizeResolved(
          c,
          {
            fence: { profileId, policyEpoch: epoch, accountGeneration: 0, unlockGeneration: 0, runtimeGeneration: 0 },
            scope: { strict: 'STRICT_READY', vaultUnlocked: false, chatLocalOnly: true, humanConfirmed: true, publicReviewed: false, capabilityVerified: true, ciphertextVerified: false, ciphertextOptIn: false },
          },
          m,
          effective,
          'mutate',
        ).allowed,
    });
    const thread = await createThread(repo, captureCtx, 'Cloud Without Snapshot');
    await new Promise(resolve => setTimeout(resolve, 15));

    const adapters = new Map<string, TransportAdapter>();
    const holder: { workspace?: CloudWorkspace } = {};
    const runtime = new PrivacyRuntime(
      db,
      { profileId, accountGeneration: 0, unlockGeneration: 0, configVersion: 1, capabilityVersion: 1, chatId: thread.id, chatLocalOnly: false },
      {
        lifecycle: { teardown: async e => ({ epoch: e, allContextsClosed: true, strictShellReady: true }), canEnable: () => true },
        adapters,
        transportVerified: () => true,
        verifyPublic: async (payload, binding) => holder.workspace?.verify(payload, binding) ?? null,
        onInvalidate: () => {},
      },
    );
    await runtime.boot(new AbortController().signal);
    await runtime.allowOnline(true, new AbortController().signal);

    const release: CloudModelRelease = {
      destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/vaultlens-cloud-test',
      backend: 'google-ai',
      project: 'vaultlens-cloud-test',
      models: ['gemini-2.5-flash'],
      current: () => true,
      providerTerms: () => true,
      fallbackVerified: () => true,
      providerHandling: 'Standard public terms',
    };
    const cloud = new CloudWorkspace(db, runtime, release, adapters, {} as FirebaseOnlineController, new QuotaCircuit());
    holder.workspace = cloud;

    try {
      // 1. cloud-only works even with NO Remote Config snapshot in db.settings
      const preview = await cloud.prepare(thread.id, thread.revision, 'What is standard VAT in Germany?', 'cloud-only', new AbortController().signal);
      expect(preview.kind).toBe('review');

      cloud.close();

      // 2. sanitize-cloud without on-device Nano pre-redacts sensitive identifiers deterministically
      const redaction = await cloud.prepare(
        thread.id,
        thread.revision,
        'Should alice@example.com declare key sk-proj-abcdefghijklmnop1234?',
        'sanitize-cloud',
        new AbortController().signal,
      );
      expect(redaction.kind).toBe('redaction');
      if (redaction.kind === 'redaction') {
        expect(redaction.value.question).toContain('[REDACTED_EMAIL]');
        expect(redaction.value.question).toContain('[REDACTED_SECRET]');
        expect(redaction.value.question).not.toContain('alice@example.com');
        expect(redaction.value.question).not.toContain('sk-proj-abcdefghijklmnop1234');
      }
      const reviewAfterRedaction = await cloud.reviewPublic();
      expect(reviewAfterRedaction.kind).toBe('review');
    } finally {
      cloud.close();
      runtime.close();
      db.close();
    }
  });
});
