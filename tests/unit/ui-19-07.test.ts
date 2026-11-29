// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FirebaseOnlineController } from '../../src/firebase/online-controller';
import type { TransportAdapter } from '../../src/core/policy/egress';
import type { Payload } from '../../src/core/policy/payload';
import { readPayload } from '../../src/core/policy/payload';
import { CloudWorkspace, type CloudModelRelease } from '../../src/core/ai/cloud-workspace';
import { ChatRun } from '../../src/core/ai/chat-run';
import { QuotaCircuit } from '../../src/core/ai/retry';
import { DeviceHost } from '../../src/core/ai/device-host';
import type { ExecutionTrace } from '../../src/core/ai/execution-trace';
import { CONFIG_SNAPSHOT_KEY, DEFAULT_CONFIG } from '../../src/core/policy/config-snapshot';
import { PrivacyRuntime } from '../../src/core/policy/host-runtime';
import type { TransportEvent } from '../../src/core/policy/stream';
import { createThread } from '../../src/core/knowledge/chats';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { KnowledgeDb, openKnowledgeDb } from '../../src/core/storage/db';
import { threadSchema } from '../../src/core/storage/schema';
import { bumpEpoch, readEpoch } from '../../src/core/storage/transactions';
import { createOperation } from '../../src/core/contracts/runtime';
import { authorizeResolved } from '../../src/core/policy/engine';

interface MockCloudBehavior {
  onSend?:
    | ((
        payload: Payload,
        signal: AbortSignal,
        emit: (event: { kind: 'chunk' | 'tool'; data: unknown }) => void,
      ) => Promise<unknown>)
    | undefined;
  onGrounding?:
    | ((
        payload: Payload,
        signal: AbortSignal,
        emit: (event: { kind: 'result'; data: unknown }) => void,
      ) => Promise<void>)
    | undefined;
  onDeviceRun?:
    | ((prompt: unknown) => Promise<{
        text: string;
        observed: 'ON_DEVICE' | 'IN_CLOUD' | 'UNKNOWN';
        finish: string;
        blocked: boolean;
        elapsedMs: number;
      }>)
    | undefined;
}

const cloudBehavior: MockCloudBehavior = {};

vi.mock('../../src/core/ai/adapters/cloud', () => ({
  onlineCloudAdapter: (
    _controller: unknown,
    options: {
      destination: string;
      backend: string;
      project: string;
      model: string;
      mode: Payload['config']['mode'];
    },
  ) => {
    let ready = options.mode === 'ONLY_IN_CLOUD';
    return Object.freeze({
      destination: options.destination,
      backend: options.backend,
      project: options.project,
      model: options.model,
      purposes: ['inference'] as const,
      mode: options.mode,
      grounding: 'none' as const,
      tools: [] as const,
      media: false,
      maxBytes: 16_384,
      prepared: () => ready,
      prepare: async () => {
        ready = true;
      },
      begin: async () => {
        throw new Error('UNEXPECTED_BEGIN');
      },
      beginStream: (payload: Payload, signal: AbortSignal) => ({
        async *[Symbol.asyncIterator]() {
          const events: TransportEvent[] = [];
          let sequence = 0;
          const emit = (event: { kind: 'chunk' | 'tool'; data: unknown }) => {
            events.push({ kind: event.kind, sequence: sequence++, data: event.data });
          };
          const result = cloudBehavior.onSend
            ? await cloudBehavior.onSend(payload, signal, emit)
            : (() => {
                const text = 'Default public answer';
                emit({ kind: 'chunk', data: text });
                return { text, observed: 'IN_CLOUD', finish: 'STOP', blocked: false, elapsedMs: 12 };
              })();
          for (const event of events) yield event;
          yield { kind: 'complete', sequence: sequence++, data: result };
        },
      }),
    });
  },
}));

vi.mock('../../src/core/ai/adapters/grounded', () => ({
  onlineGroundingAdapter: (
    _controller: unknown,
    options: {
      destination: string;
      backend: string;
      project: string;
      model: string;
      feature: 'search' | 'url-context';
    },
  ) =>
    Object.freeze({
      destination: options.destination,
      backend: options.backend,
      project: options.project,
      model: options.model,
      purposes: ['grounding'] as const,
      mode: 'ONLY_IN_CLOUD' as const,
      grounding: options.feature,
      tools: [] as const,
      media: false,
      maxBytes: 16_384,
      begin: async (payload: Payload, signal: AbortSignal) => {
        let captured: unknown;
        if (cloudBehavior.onGrounding) {
          await cloudBehavior.onGrounding(payload, signal, event => {
            if (event.kind === 'result') captured = event.data;
          });
        }
        return captured;
      },
    }),
}));

vi.mock('../../src/core/ai/adapters/device', () => {
  class FakeDeviceAdapter {
    state: 'unavailable' | 'downloadable' | 'ready' = 'downloadable';
    async prepare(_signal: AbortSignal, progress: (n: number) => void) {
      progress(1);
      this.state = 'ready';
    }
    async run(_ctx: unknown, prompt: unknown) {
      if (cloudBehavior.onDeviceRun) {
        return cloudBehavior.onDeviceRun(prompt);
      }
      return {
        text: '{"question":"Public question?","independent":true,"uncertain":false}',
        observed: 'ON_DEVICE' as const,
        finish: 'STOP',
        blocked: false,
        elapsedMs: 5,
      };
    }
    async stream() {
      return {
        text: 'Local stream',
        observed: 'ON_DEVICE' as const,
        finish: 'STOP',
        blocked: false,
        elapsedMs: 5,
      };
    }
    invalidate() {
      this.state = 'unavailable';
    }
  }
  return {
    openDeviceAI: () => ({ ai: {}, dispose: async () => {} }),
    DeviceAdapter: FakeDeviceAdapter,
    deviceConstraints: {
      plan: {},
      assessment: {},
      rewrite: {},
      enum: {},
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

const PROJECT_ID = 'vaultlens-cloud-test';
const DESTINATION = 'https://firebasevertexai.googleapis.com/v1/projects/vaultlens-cloud-test';

async function setupCloudHarness(options?: {
  withWeb?: boolean;
  withDevice?: boolean;
}): Promise<{
  db: KnowledgeDb;
  profileId: string;
  threadId: string;
  runtime: PrivacyRuntime;
  adapters: Map<string, TransportAdapter>;
  workspace: CloudWorkspace;
}> {
  const db = await openKnowledgeDb(() => {});
  const rawTransaction = db.transaction.bind(db);
  db.transaction = ((mode: string, tables: unknown, scope: unknown) => {
    if (
      mode === 'rw' &&
      Array.isArray(tables) &&
      tables.includes(db.normalRecords) &&
      !tables.includes(db.budgets)
    ) {
      return (rawTransaction as (...args: unknown[]) => unknown)(
        mode,
        [...tables, db.budgets],
        scope,
      );
    }
    return (rawTransaction as (...args: unknown[]) => unknown)(mode, tables, scope);
  }) as typeof db.transaction;
  const profileId = crypto.randomUUID();
  await db.settings.put({
    key: CONFIG_SNAPSHOT_KEY,
    value: JSON.stringify({
      schema: 1,
      version: 1,
      config: { ...DEFAULT_CONFIG, cloud_model: 'gemini-3.5-flash-lite' },
    }),
  });
  // Write routing config snapshot with valid fetchedAt via parse-compatible payload:
  await db.settings.put({
    key: CONFIG_SNAPSHOT_KEY,
    value: JSON.stringify({
      project: PROJECT_ID,
      version: 1,
      fetchedAt: Date.now(),
      config: { ...DEFAULT_CONFIG, cloud_model: 'gemini-3.5-flash-lite' },
    }),
  });

  // Create thread BEFORE booting runtime so BroadcastChannel settles cleanly
  const epoch = await readEpoch(db);
  const captureCtx = createOperation(
    {
      operationId: crypto.randomUUID(),
      profileId,
      policyEpoch: epoch,
      configVersion: 1,
      capabilityVersion: 1,
      purpose: 'capture',
    },
    10_000,
    new AbortController().signal,
  );
  const repo = new KnowledgeRepository(db, {
    current: c => c === captureCtx,
    allows: (c, m, _op, effective) =>
      c === captureCtx &&
      authorizeResolved(
        c,
        {
          fence: {
            profileId,
            policyEpoch: epoch,
            accountGeneration: 0,
            unlockGeneration: 0,
            runtimeGeneration: 0,
          },
          scope: {
            strict: 'STRICT_READY',
            vaultUnlocked: false,
            chatLocalOnly: true,
            humanConfirmed: true,
            publicReviewed: false,
            capabilityVerified: true,
            ciphertextVerified: false,
            ciphertextOptIn: false,
          },
        },
        m,
        effective,
        'mutate',
      ).allowed,
  });
  const threadReceipt = await createThread(repo, captureCtx, 'Cloud Discussion');
  await new Promise(resolve => setTimeout(resolve, 20));

  const adapters = new Map<string, TransportAdapter>();
  const holder: { workspace?: CloudWorkspace } = {};
  const runtime = new PrivacyRuntime(
    db,
    {
      profileId,
      accountGeneration: 0,
      unlockGeneration: 0,
      configVersion: 1,
      capabilityVersion: 1,
      chatId: threadReceipt.id,
      chatLocalOnly: false,
    },
    {
      lifecycle: {
        teardown: async teardownEpoch => ({
          epoch: teardownEpoch,
          allContextsClosed: true,
          strictShellReady: true,
        }),
        canEnable: () => true,
      },
      adapters,
      transportVerified: () => true,
      verifyPublic: async (payload, binding) => holder.workspace?.verify(payload, binding) ?? null,
      onInvalidate: () => {},
    },
  );
  const signal = new AbortController().signal;
  expect(await runtime.boot(signal)).toBe('STRICT_READY');
  expect(await runtime.allowOnline(true, signal)).toBe('ONLINE_ALLOWED');

  const release: CloudModelRelease = {
    destination: DESTINATION,
    backend: 'google-ai',
    project: PROJECT_ID,
    models: ['gemini-3.5-flash-lite'],
    current: () => true,
    providerTerms: () => true,
    fallbackVerified: () => true,
    providerHandling: 'Google AI Studio standard terms',
    hybridSetupDestination: 'https://hybrid.example.test/setup',
    ...(options?.withWeb
      ? {
          web: {
            evidence: () => ({
              entitled: () => true,
              termsAccepted: () => true,
              displayVerified: () => true,
              budgetVerified: () => true,
              publicUrlVerified: () => true,
            }),
          },
        }
      : {}),
  };

  const workspace = new CloudWorkspace(
    db,
    runtime,
    release,
    adapters,
    {} as FirebaseOnlineController,
    new QuotaCircuit(),
  );
  holder.workspace = workspace;

  if (options?.withDevice) {
    const device = new DeviceHost(
      {
        config: {
          state: 'configured',
          config: {
            projectId: PROJECT_ID,
            apiKey: 'test-key',
            appId: '1:1:web:1',
            authDomain: 'localhost',
          },
        },
        preparedOffline: () => true,
        current: () => true,
        structured: () => true,
      },
      async () => true,
    );
    await device.prepare(new AbortController().signal, () => {});
    workspace.attachDevice(device);
  }

  return {
    db,
    profileId,
    threadId: threadReceipt.id,
    runtime,
    adapters,
    workspace,
  };
}

describe('UI-19.07 ordinary cloud response integration', () => {
  beforeEach(() => {
    stubBrowserGlobals();
    cloudBehavior.onSend = undefined;
    cloudBehavior.onGrounding = undefined;
    cloudBehavior.onDeviceRun = undefined;
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    const db = new KnowledgeDb();
    await db.delete();
  });

  it('attaches inert illustrative blocks with accurate observed engine (IN_CLOUD, hybrid ON_DEVICE, and sanitize-cloud ON_DEVICE) and keeps turn.text intact', async () => {
    // 1. Ordinary cloud-only response (IN_CLOUD) with illustrative diagram + forged exact-computed chart (rejected)
    const harness1 = await setupCloudHarness({ withDevice: true });
    try {
      const diagramText = [
        'Overview of stages.',
        '```mermaid',
        'flowchart LR',
        '  A["Draft"] --> B["Review"]',
        '```',
        '```vaultlens-blocks',
        JSON.stringify({
          version: 1,
          blocks: [
            {
              version: 1,
              kind: 'chart',
              title: 'Forged Chart',
              chartKind: 'bar',
              toolHandle: crypto.randomUUID(),
            },
          ],
        }),
        '```',
      ].join('\n');

      cloudBehavior.onSend = async (_payload, _signal, emit) => {
        emit({ kind: 'chunk', data: diagramText });
        return {
          text: diagramText,
          observed: 'IN_CLOUD',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 20,
        };
      };

      const preview1 = await harness1.workspace.prepare(
        harness1.threadId,
        1,
        'Explain a standard approval workflow',
        'cloud-only',
        new AbortController().signal,
      );
      expect(preview1.kind).toBe('review');
      if (preview1.kind !== 'review') throw new Error('Expected review');
      expect(await harness1.workspace.approve(preview1.value.id)).toBe(true);
      const chunks1: string[] = [];
      let trace1: ExecutionTrace | undefined;
      await harness1.workspace.send(
        preview1.value.id,
        c => chunks1.push(c),
        t => {
          trace1 = t;
        },
      );
      expect(chunks1.join('')).toBe(diagramText);
      expect(trace1?.observed).toBe('IN_CLOUD');

      const stored1 = await harness1.db.normalRecords.get([harness1.profileId, harness1.threadId]);
      const turns1 = threadSchema.parse(stored1?.value.payload.fields).turns;
      expect(turns1).toHaveLength(2);
      expect(turns1[1]?.text).toBe(`[Uncited inference] [Ordinary generation; not live research] ${diagramText}`);
      expect(turns1[1]?.blocks).toHaveLength(1);
      expect(turns1[1]?.blocks?.[0]).toMatchObject({
        kind: 'diagram',
        observed: 'IN_CLOUD',
        grounding: 'illustrative',
        sources: [],
      });
    } finally {
      harness1.workspace.close();
      harness1.runtime.close();
      harness1.db.close();
      const tmp = new KnowledgeDb();
      await tmp.delete();
    }

    // 2. Hybrid prefer-cloud falling back to ON_DEVICE stamps ON_DEVICE on illustrative table
    const harness2 = await setupCloudHarness({ withDevice: true });
    try {
      const tableText = [
        '| Option | Latency |',
        '| --- | --- |',
        '| Local | Fast |',
      ].join('\n');
      cloudBehavior.onSend = async (_payload, _signal, emit) => {
        emit({ kind: 'chunk', data: tableText });
        return {
          text: tableText,
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 15,
        };
      };
      const preview2 = await harness2.workspace.prepare(
        harness2.threadId,
        1,
        'Compare local vs remote latency conceptually',
        'prefer-cloud',
        new AbortController().signal,
      );
      if (preview2.kind !== 'review') throw new Error('Expected review');
      if (preview2.prepareRequired) {
        expect(await harness2.workspace.preparePreferred()).toBe(true);
      }
      expect(await harness2.workspace.approve(preview2.value.id)).toBe(true);
      await harness2.workspace.send(preview2.value.id);
      const stored2 = await harness2.db.normalRecords.get([harness2.profileId, harness2.threadId]);
      const turns2 = threadSchema.parse(stored2?.value.payload.fields).turns;
      expect(turns2[1]?.blocks).toHaveLength(1);
      expect(turns2[1]?.blocks?.[0]).toMatchObject({
        kind: 'table',
        observed: 'ON_DEVICE',
        grounding: 'illustrative',
        sources: [],
      });
    } finally {
      harness2.workspace.close();
      harness2.runtime.close();
      harness2.db.close();
      const tmp = new KnowledgeDb();
      await tmp.delete();
    }

    // 3. sanitize-cloud with successful ON_DEVICE synthesis stamps ON_DEVICE
    const harness3 = await setupCloudHarness({ withDevice: true });
    try {
      cloudBehavior.onDeviceRun = async prompt => {
        const raw = String(prompt);
        if (raw.includes('Answer the original locally')) {
          return {
            text: [
              'Synthesized locally.',
              '```mermaid',
              'sequenceDiagram',
              '  User->>App: Ask',
              '```',
            ].join('\n'),
            observed: 'ON_DEVICE',
            finish: 'STOP',
            blocked: false,
            elapsedMs: 9,
          };
        }
        return {
          text: JSON.stringify({
            question: 'How does standard approval routing work?',
            independent: true,
            uncertain: false,
          }),
          observed: 'ON_DEVICE',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 6,
        };
      };
      cloudBehavior.onSend = async () => ({
        text: 'Public answer prose only',
        observed: 'IN_CLOUD',
        finish: 'STOP',
        blocked: false,
        elapsedMs: 14,
      });

      const redaction = await harness3.workspace.prepare(
        harness3.threadId,
        1,
        'How should I structure my team approval?',
        'sanitize-cloud',
        new AbortController().signal,
      );
      expect(redaction.kind).toBe('redaction');
      const review3 = await harness3.workspace.reviewPublic();
      if (review3.kind !== 'review') throw new Error('Expected review');
      expect(await harness3.workspace.approve(review3.value.id)).toBe(true);
      await harness3.workspace.send(review3.value.id);

      const stored3 = await harness3.db.normalRecords.get([harness3.profileId, harness3.threadId]);
      const turns3 = threadSchema.parse(stored3?.value.payload.fields).turns;
      expect(turns3).toHaveLength(2);
      expect(turns3[1]?.text).toContain('[Local synthesis of ordinary public generation; not live research]');
      expect(turns3[1]?.blocks).toHaveLength(1);
      expect(turns3[1]?.blocks?.[0]).toMatchObject({
        kind: 'diagram',
        archetype: 'sequence',
        observed: 'ON_DEVICE',
        grounding: 'illustrative',
        sources: [],
      });
    } finally {
      harness3.workspace.close();
      harness3.runtime.close();
      harness3.db.close();
    }
  });

  it('rejects outbound payload modification after CloudReview and falls back cleanly on plain prose', async () => {
    const harness = await setupCloudHarness();
    try {
      const preview = await harness.workspace.prepare(
        harness.threadId,
        1,
        'Plain text question',
        'cloud-only',
        new AbortController().signal,
      );
      if (preview.kind !== 'review') throw new Error('Expected review');

      // Modifying outbound Payload invalidates verify / review admission
      const originalPayload = readPayload(preview.value.candidate);
      const tampered = { ...originalPayload, query: 'Tampered query' };
      const verifiedTampered = await harness.workspace.verify(tampered, {
        fence: {
          profileId: harness.profileId,
          policyEpoch: await readEpoch(harness.db),
          accountGeneration: 0,
          unlockGeneration: 0,
          runtimeGeneration: 0,
        },
        sessionId: 'tampered',
        chatId: harness.threadId,
        configVersion: 1,
        capabilityVersion: 1,
        sources: [],
      });
      expect(verifiedTampered).toBeNull();

      // Plain prose answer falls back cleanly with blocks undefined
      cloudBehavior.onSend = async (_payload, _signal, emit) => {
        emit({ kind: 'chunk', data: 'Plain cloud prose.' });
        return {
          text: 'Plain cloud prose.',
          observed: 'IN_CLOUD',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 10,
        };
      };
      expect(await harness.workspace.approve(preview.value.id)).toBe(true);
      await harness.workspace.send(preview.value.id);
      const stored = await harness.db.normalRecords.get([harness.profileId, harness.threadId]);
      const turns = threadSchema.parse(stored?.value.payload.fields).turns;
      expect(turns).toHaveLength(2);
      expect(turns[1]?.blocks).toBeUndefined();
    } finally {
      harness.workspace.close();
      harness.runtime.close();
      harness.db.close();
    }
  });

  it('excludes grounding responses from rich block transformation and drops late results on revoked grants', async () => {
    const harness = await setupCloudHarness({ withWeb: true });
    try {
      // 1. Grounding path stays strictly ephemeral display-only (even if text contains mermaid/blocks)
      cloudBehavior.onGrounding = async (_payload, _signal, emit) => {
        emit({
          kind: 'result',
          data: {
            channel: 'ephemeral-display-only',
            feature: 'search',
            text: 'Public grounded answer\n```mermaid\nflowchart TD\nA-->B\n```',
            sources: [{ url: 'https://sqlite.org/about.html', title: 'SQLite' }],
            segments: [{ start: 0, end: 6, chunks: [0] }],
            searchWidget: 'required-widget',
          },
        });
      };

      const groundPreview = await harness.workspace.prepare(
        harness.threadId,
        1,
        'What is SQLite?',
        'cloud-only',
        new AbortController().signal,
        undefined,
        undefined,
        undefined,
        undefined,
        { feature: 'search', urls: [] },
      );
      if (groundPreview.kind !== 'review') throw new Error('Expected review');
      expect(await harness.workspace.approve(groundPreview.value.id)).toBe(true);
      expect(await harness.workspace.sendGrounding(groundPreview.value.id)).toBe(true);
      const display = await harness.workspace.readGrounding();
      expect(display?.channel).toBe('ephemeral-display-only');
      expect('blocks' in (display ?? {})).toBe(false);

      // Zero persistence on thread from grounding
      const afterGrounding = await harness.db.normalRecords.get([
        harness.profileId,
        harness.threadId,
      ]);
      expect(threadSchema.parse(afterGrounding?.value.payload.fields).turns).toHaveLength(0);

      // Close pending grounding session before ordinary test
      harness.workspace.close();

      // 2. Revoked grant / bumped epoch mid-stream drops late response completely
      const preview = await harness.workspace.prepare(
        harness.threadId,
        1,
        'Ordinary prompt that becomes stale',
        'cloud-only',
        new AbortController().signal,
      );
      if (preview.kind !== 'review') throw new Error('Expected review');
      expect(await harness.workspace.approve(preview.value.id)).toBe(true);

      cloudBehavior.onSend = async () => {
        const cur = await readEpoch(harness.db);
        await bumpEpoch(harness.db, cur);
        return {
          text: '```mermaid\nflowchart TD\nA-->B\n```',
          observed: 'IN_CLOUD',
          finish: 'STOP',
          blocked: false,
          elapsedMs: 10,
        };
      };
      await expect(harness.workspace.send(preview.value.id)).rejects.toThrow();

      const afterStale = await harness.db.normalRecords.get([
        harness.profileId,
        harness.threadId,
      ]);
      expect(afterStale?.value.metadata.revision).toBe(1);
      expect(threadSchema.parse(afterStale?.value.payload.fields).turns).toHaveLength(0);
    } finally {
      harness.workspace.close();
      harness.runtime.close();
      harness.db.close();
    }
  });

  it('attaches illustrative blocks on ChatRun inference final events while excluding grounding', async () => {
    const ctx = createOperation(
      {
        operationId: crypto.randomUUID(),
        profileId: crypto.randomUUID(),
        policyEpoch: 0,
        configVersion: 1,
        capabilityVersion: 1,
        purpose: 'infer',
      },
      60_000,
      new AbortController().signal,
    );
    const events: Array<{ kind: string; blocks?: unknown }> = [];
    const saveLocal = vi.fn(async () => {});
    const run = new ChatRun(ctx, {
      current: async () => true,
      emit: event => events.push(event as { kind: string; blocks?: unknown }),
      saveLocal,
    });
    const text = '```mermaid\nflowchart TD\n  A["Start"] --> B["End"]\n```';
    await run.local(
      async () => ({
        text,
        observed: 'ON_DEVICE',
        finish: 'STOP',
        blocked: false,
        elapsedMs: 4,
      }),
      [],
    );
    expect(saveLocal).toHaveBeenCalledTimes(1);
    const finalEvent = events.find(e => e.kind === 'final');
    expect(finalEvent?.blocks).toHaveLength(1);
  });
});
