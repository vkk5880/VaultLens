// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { GenerativeModel, InferenceSource } from 'firebase/ai';
import type { FirebaseOnlineController } from '../../src/firebase/online-controller';
import type { ServiceRegistry } from '../../src/firebase/service-registry';
import type { TransportAdapter } from '../../src/core/policy/egress';
import { readPayload } from '../../src/core/policy/payload';
import { PrivacyRuntime } from '../../src/core/policy/host-runtime';
import { DEFAULT_CONFIG } from '../../src/core/policy/config-snapshot';
import { authorizeResolved } from '../../src/core/policy/engine';
import { QuotaCircuit } from '../../src/core/ai/retry';
import { CloudWorkspace, type CloudModelRelease } from '../../src/core/ai/cloud-workspace';
import {
  deriveSmartTitleSync,
  isPlaceholderTitle,
  refineTitleWithModel,
} from '../../src/core/ai/auto-title';
import { LocalWorkspace, createWorkspaceRelease } from '../../src/core/knowledge/local-workspace';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { createThread } from '../../src/core/knowledge/chats';
import { KnowledgeDb, openKnowledgeDb } from '../../src/core/storage/db';
import { threadSchema } from '../../src/core/storage/schema';
import { readEpoch } from '../../src/core/storage/transactions';
import { createOperation } from '../../src/core/contracts/runtime';

const deviceMockState = {
  onRun: undefined as
    | ((prompt: unknown) => Promise<{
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
    async prepare(_signal: AbortSignal, progress: (n: number) => void) {
      progress(1);
      this.state = 'ready';
    }
    async run(_ctx: unknown, prompt: unknown) {
      if (deviceMockState.onRun) return deviceMockState.onRun(prompt);
      return {
        text: 'Refined Device Title',
        observed: 'ON_DEVICE' as const,
        finish: 'STOP',
        blocked: false,
        elapsedMs: 5,
      };
    }
    async stream() {
      return {
        text: 'Device stream response',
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

const settleBroadcast = () => new Promise(resolve => setTimeout(resolve, 25));

async function withRepo(
  db: KnowledgeDb,
  profileId: string,
  purpose: 'capture' | 'mutate',
  work: (ctx: ReturnType<typeof createOperation>, repo: KnowledgeRepository) => Promise<void>,
) {
  const epoch = await readEpoch(db);
  const ctx = createOperation(
    {
      operationId: crypto.randomUUID(),
      profileId,
      policyEpoch: epoch,
      configVersion: 1,
      capabilityVersion: 1,
      purpose,
    },
    10_000,
    new AbortController().signal,
  );
  const repo = new KnowledgeRepository(db, {
    current: c => c === ctx,
    allows: (c, m, _op, effective) =>
      c === ctx &&
      authorizeResolved(
        c,
        {
          fence: { profileId, policyEpoch: epoch, accountGeneration: 0, unlockGeneration: 0, runtimeGeneration: 0 },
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
    allowsPolicyChange: () => true,
  });
  await work(ctx, repo);
}

describe('ux-03 universal workspace RAG, privacy-tiered cloud RAG & auto-title', () => {
  beforeEach(() => {
    stubBrowserGlobals();
    deviceMockState.onRun = undefined;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    const db = new KnowledgeDb();
    await db.delete();
  });

  it('retrieves across notes, receipts, contacts, facts, datasets, and prior chats while excluding the active thread', async () => {
    const workspace = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      createWorkspaceRelease({}),
    );

    try {
      const note = await workspace.capture({
        kind: 'note',
        title: 'Architecture Decision',
        tags: ['architecture'],
        fields: { text: 'VaultLens stores canonical records in IndexedDB with strict policy epochs.' },
      });

      const receipt = await workspace.capture({
        kind: 'receipt',
        title: 'Team Coffee Receipt',
        tags: ['expense'],
        fields: {
          text: 'Espresso beans and filters for sprint review',
          vendor: 'Nimbus Roasters',
          total: { minor: 4850, currency: 'USD' },
          date: { date: '2026-03-15', zone: 'UTC' },
        },
      });

      const contact = await workspace.capture({
        kind: 'contact',
        title: 'Clinic Specialist',
        tags: ['medical'],
        fields: {
          text: 'Primary cardiologist referral',
          name: 'Dr. Elena Vance',
          email: 'elena@clinic.example',
          phone: '555-0148',
        },
      });

      const fact = await workspace.capture({
        kind: 'fact',
        title: 'Office Wi-Fi Gateway',
        tags: ['network'],
        fields: {
          text: '',
          subject: 'Office router',
          predicate: 'uses subnet',
          value: '10.24.8.0/24',
        },
      });

      // Dataset record + manifest
      const dsNote = await workspace.capture({
        kind: 'dataset',
        title: 'Infrastructure Spend CSV',
        tags: ['finance'],
        fields: { text: 'Monthly infrastructure expenses', attachmentId: crypto.randomUUID(), rows: 2 },
      });
      const updatedDs = await workspace.read(dsNote.receipt.id);
      const db = new KnowledgeDb();
      await db.datasetManifest.put({
        profileId: updatedDs!.metadata.profileId,
        id: dsNote.receipt.id,
        manifest: {
          version: 1,
          source: {
            id: dsNote.receipt.id,
            profileId: updatedDs!.metadata.profileId,
            revision: updatedDs!.metadata.revision,
            policyVersion: updatedDs!.metadata.policy.version,
          },
          hash: updatedDs!.payload.hash ?? '0'.repeat(64),
          locale: 'canonical',
          timezone: 'UTC',
          encoding: 'utf-8',
          delimiter: ',',
          rowCount: 2,
          rejected: [],
          partial: false,
          nullCounts: [0, 0],
          columns: [
            { id: 'c1', label: 'Category', type: 'string', scale: 0, unit: null, currency: null },
            { id: 'c2', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
          ],
        },
        batches: [],
        digest: '0'.repeat(64),
      });
      db.close();

      // Prior chat thread with completed turns
      const priorChat = await workspace.newChat('Kubernetes Upgrade Plan');
      await workspace.addUserTurn(
        priorChat.id,
        priorChat.revision,
        'Remember that our Kubernetes cluster upgrades on Saturday midnight.',
        null,
        crypto.randomUUID(),
      );

      // Active chat thread querying each record kind
      const activeChat = await workspace.newChat('Active Workspace Query');
      let rev = activeChat.revision;
      await settleBroadcast();

      const receiptAns = await workspace.answerChat(
        activeChat.id,
        rev,
        'How much did we spend at Nimbus Roasters?',
        new AbortController().signal,
        false,
      );
      rev++;
      await settleBroadcast();
      expect(receiptAns.evidence.some(s => s.id === receipt.receipt.id)).toBe(true);
      expect(receiptAns.text).toContain('Nimbus Roasters');
      expect(receiptAns.text).toContain('48.50 USD');

      const contactAns = await workspace.answerChat(
        activeChat.id,
        rev,
        'What is the email for Dr. Elena Vance?',
        new AbortController().signal,
        false,
      );
      rev++;
      await settleBroadcast();
      expect(contactAns.evidence.some(s => s.id === contact.receipt.id)).toBe(true);
      expect(contactAns.text).toContain('elena@clinic.example');

      const factAns = await workspace.answerChat(
        activeChat.id,
        rev,
        'What subnet does the office router use?',
        new AbortController().signal,
        false,
      );
      rev++;
      await settleBroadcast();
      expect(factAns.evidence.some(s => s.id === fact.receipt.id)).toBe(true);
      expect(factAns.text).toContain('10.24.8.0/24');

      const noteAns = await workspace.answerChat(
        activeChat.id,
        rev,
        'Where does VaultLens store canonical records?',
        new AbortController().signal,
        false,
      );
      rev++;
      await settleBroadcast();
      expect(noteAns.evidence.some(s => s.id === note.receipt.id)).toBe(true);
      expect(noteAns.text).toContain('IndexedDB');

      const priorChatAns = await workspace.answerChat(
        activeChat.id,
        rev,
        'When does our Kubernetes cluster upgrade?',
        new AbortController().signal,
        false,
      );
      rev++;
      await settleBroadcast();
      expect(priorChatAns.evidence.some(s => s.id === priorChat.id)).toBe(true);
      expect(priorChatAns.evidence.some(s => s.id === activeChat.id)).toBe(false);
      expect(priorChatAns.text).toContain('Saturday midnight');

      const datasetAns = await workspace.answerChat(
        activeChat.id,
        rev,
        'Summarize my Infrastructure Spend CSV dataset',
        new AbortController().signal,
        false,
      );
      expect(datasetAns.evidence.some(s => s.id === dsNote.receipt.id)).toBe(true);
    } finally {
      workspace.close();
    }
  });

  it('includes ONLY APPROVED_CLOUD records in CloudWorkspace snippets and strictly excludes NEVER, CIPHERTEXT_ONLY, and VAULT records', async () => {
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
    const projectId = 'vaultlens-cloud-rag-test';
    const realApp = initializeApp(
      { apiKey: 'AIzaTestKey123', appId: '1:123:web:rag', projectId },
      'ux03-rag-' + crypto.randomUUID(),
    );

    let thread!: Awaited<ReturnType<typeof createThread>>;
    await withRepo(db, profileId, 'capture', async (ctx, repo) => {
      thread = await createThread(repo, ctx, 'Cloud RAG Session');
    });

    const now = new Date().toISOString();

    // 1. APPROVED_CLOUD record
    const approvedId = crypto.randomUUID();
    await withRepo(db, profileId, 'capture', async (ctx, repo) => {
      await repo.save(
        ctx,
        {
          metadata: {
            schemaVersion: 1,
            id: approvedId,
            profileId,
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
            title: 'Q3 Public Launch Schedule',
            tags: ['launch', 'public'],
            capturedAt: now,
            mime: null,
            hash: null,
            fields: { text: 'Public beta for Q3 Launch opens October 15 with open registration.' },
          },
        },
        null,
      );
    });
    await withRepo(db, profileId, 'mutate', async (ctx, repo) => {
      await repo.changeNormalPolicy(ctx, approvedId, 1, 1, { egress: 'APPROVED_CLOUD', sync: 'NEVER' }, true);
    });

    // 2. NEVER record (private)
    const neverId = crypto.randomUUID();
    await withRepo(db, profileId, 'capture', async (ctx, repo) => {
      await repo.save(
        ctx,
        {
          metadata: {
            schemaVersion: 1,
            id: neverId,
            profileId,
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
            title: 'Private Q3 Launch Budget',
            tags: ['launch', 'confidential'],
            capturedAt: now,
            mime: null,
            hash: null,
            fields: { text: 'PRIVATE_NEVER_SENTINEL: Secret budget for Q3 Launch is 999k.' },
          },
        },
        null,
      );
    });

    // 3. CIPHERTEXT_ONLY record
    const cipherId = crypto.randomUUID();
    await withRepo(db, profileId, 'capture', async (ctx, repo) => {
      await repo.save(
        ctx,
        {
          metadata: {
            schemaVersion: 1,
            id: cipherId,
            profileId,
            revision: 1,
            kind: 'note',
            policy: { storage: 'NORMAL', egress: 'CIPHERTEXT_ONLY', sync: 'CIPHERTEXT_OPT_IN', version: 1 },
            createdAt: now,
            updatedAt: now,
            state: 'active',
            lineage: [],
            origin: 'captured',
          },
          payload: {
            title: 'Ciphertext Sync Only Launch Note',
            tags: ['launch'],
            capturedAt: now,
            mime: null,
            hash: null,
            fields: { text: 'CIPHERTEXT_ONLY_SENTINEL: Encrypted sync only Q3 Launch details.' },
          },
        },
        null,
      );
    });

    // 4. VAULT encrypted envelope record
    await db.vaultEnvelopes.put({
      profileId,
      id: crypto.randomUUID(),
      revision: 1,
      envelopeVersion: 1,
      ciphertext: new TextEncoder().encode('VAULT_SECRET_SENTINEL'),
    });

    await settleBroadcast();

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
        chatId: thread.id,
        chatLocalOnly: false,
      },
      {
        lifecycle: {
          teardown: async e => ({ epoch: e, allContextsClosed: true, strictShellReady: true }),
          canEnable: () => true,
        },
        adapters,
        transportVerified: () => true,
        verifyPublic: async (payload, binding) => holder.workspace?.verify(payload, binding) ?? null,
        onInvalidate: () => {},
      },
    );
    await runtime.boot(new AbortController().signal);
    await runtime.allowOnline(true, new AbortController().signal);

    const registry = { signal: new AbortController().signal, add: vi.fn() } as unknown as ServiceRegistry;
    const controller = {
      withApp: <T>(_s: AbortSignal, fn: (app: FirebaseApp, reg: ServiceRegistry) => T) => fn(realApp, registry),
    } as unknown as FirebaseOnlineController;

    const release: CloudModelRelease = {
      destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/' + projectId,
      backend: 'google-ai',
      project: projectId,
      models: [DEFAULT_CONFIG.cloud_model],
      current: () => true,
      providerTerms: () => true,
      fallbackVerified: () => true,
      providerHandling: 'Standard terms',
    };

    const cloud = new CloudWorkspace(db, runtime, release, adapters, controller, new QuotaCircuit());
    holder.workspace = cloud;

    const streamSpy = vi.spyOn(GenerativeModel.prototype, 'generateContentStream').mockResolvedValue({
      stream: (async function* () {
        yield {
          inferenceSource: InferenceSource.IN_CLOUD,
          candidates: [{ content: { parts: [{ text: 'Q3 Launch beta opens October 15.' }] } }],
          text: () => 'Q3 Launch beta opens October 15.',
        };
      })(),
      response: Promise.resolve({
        inferenceSource: InferenceSource.IN_CLOUD,
        candidates: [{ finishReason: 'STOP' }],
        text: () => 'Q3 Launch beta opens October 15.',
      }),
    } as never);

    try {
      const preview = await cloud.prepare(
        thread.id,
        thread.revision,
        'When does the Q3 Launch public beta open?',
        'cloud-only',
        new AbortController().signal,
      );
      expect(preview.kind).toBe('review');
      if (preview.kind !== 'review') throw new Error('Expected review preview');

      const outboundPayload = readPayload(preview.value.candidate);
      expect(outboundPayload.snippets).toEqual([
        'Public beta for Q3 Launch opens October 15 with open registration.',
      ]);
      expect(outboundPayload.system).toContain('approved public workspace snippets');
      expect(preview.value.candidate.serialized).not.toContain('PRIVATE_NEVER_SENTINEL');
      expect(preview.value.candidate.serialized).not.toContain('CIPHERTEXT_ONLY_SENTINEL');
      expect(preview.value.candidate.serialized).not.toContain('VAULT_SECRET_SENTINEL');
      expect(preview.value.candidate.serialized).not.toContain(approvedId);
      expect(preview.value.candidate.serialized).not.toContain(profileId);

      // Tampered binding sources must fail verify()
      const tamperedVerify = await cloud.verify(outboundPayload, {
        fence: {
          profileId,
          policyEpoch: await readEpoch(db),
          accountGeneration: 0,
          unlockGeneration: 0,
          runtimeGeneration: 0,
        },
        sessionId: 'wrong-session',
        chatId: thread.id,
        configVersion: 1,
        capabilityVersion: 1,
        sources: [{ id: neverId, profileId, revision: 1, policyVersion: 1 }],
      });
      expect(tamperedVerify).toBeNull();

      expect(await cloud.approve(preview.value.id)).toBe(true);
      await cloud.send(preview.value.id);

      expect(streamSpy).toHaveBeenCalledTimes(1);
      const sentPrompt = String(streamSpy.mock.calls[0]?.[0] ?? '');
      expect(sentPrompt).toContain('Public beta for Q3 Launch opens October 15 with open registration.');
      expect(sentPrompt).not.toContain('PRIVATE_NEVER_SENTINEL');
      expect(sentPrompt).not.toContain('CIPHERTEXT_ONLY_SENTINEL');

      const updatedThread = await db.normalRecords.get([profileId, thread.id]);
      const turns = threadSchema.parse(updatedThread?.value.payload.fields).turns;
      expect(turns).toHaveLength(2);
      expect(turns[1]?.evidence.some(s => s.id === approvedId)).toBe(true);
      expect(turns[1]?.text).not.toContain('[Uncited inference]');
      expect(turns[1]?.blocks?.[0]).toMatchObject({
        kind: 'reference-preview',
        observed: 'IN_CLOUD',
      });
    } finally {
      cloud.close();
      runtime.close();
      await deleteApp(realApp);
      db.close();
    }
  });

  it('supports auto-title helpers and LocalWorkspace createChatWithOptions, autoNameRecord, and syncAccountProfile', async () => {
    expect(isPlaceholderTitle('', 'chat')).toBe(true);
    expect(isPlaceholderTitle('New chat', 'chat')).toBe(true);
    expect(isPlaceholderTitle('Untitled', 'note')).toBe(true);
    expect(isPlaceholderTitle('Untitled note', 'note')).toBe(true);
    expect(isPlaceholderTitle('Untitled chat', 'chat')).toBe(true);
    expect(isPlaceholderTitle('Q3 Marketing Budget', 'chat')).toBe(false);

    expect(deriveSmartTitleSync('Can you please tell me about Q3 marketing budget summary?', 'chat')).toBe(
      'Q3 Marketing Budget Summary',
    );
    expect(
      deriveSmartTitleSync(
        'Selected local context:\n\nNote A\n\n---\n\nQuestion: What is our NDA renewal notice period?',
        'chat',
      ),
    ).toBe('NDA Renewal Notice Period');
    expect(deriveSmartTitleSync('# [Project Roadmap](https://example.com/plan) **2026**', 'note')).toBe(
      'Project Roadmap 2026',
    );
    expect(deriveSmartTitleSync('   ', 'chat')).toBe('New chat');
    expect(deriveSmartTitleSync('   ', 'note')).toBe('Quick note');

    expect(
      await refineTitleWithModel(
        'Quarterly revenue grew 18% across EMEA.',
        'note',
        async () => '"EMEA Quarterly Revenue Growth."',
        new AbortController().signal,
      ),
    ).toBe('EMEA Quarterly Revenue Growth');
    const aborted = new AbortController();
    aborted.abort();
    expect(
      await refineTitleWithModel('Some text', 'chat', async () => 'Ignored', aborted.signal),
    ).toBeNull();

    const baseRelease = createWorkspaceRelease({});
    const workspace = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      undefined,
      undefined,
      undefined,
      {
        ...baseRelease,
        inference: {
          device: {
            config: {
              state: 'configured',
              config: {
                projectId: 'vaultlens-local-test',
                apiKey: 'test-key',
                appId: '1:1:web:1',
                authDomain: 'localhost',
              },
            },
            preparedOffline: () => true,
            current: () => true,
            structured: () => true,
          },
          contextChars: 8192,
          deletionVerified: () => true,
        },
      },
    );

    try {
      expect(workspace.syncAccountProfile).toBeNull();

      // Independent 2-axis privacy pairs allowed; malformed egress rejected cleanly
      const localSyncedChat = await workspace.createChatWithOptions({
        egress: 'NEVER',
        sync: 'CIPHERTEXT_OPT_IN',
      });
      const localSyncedRecord = await workspace.read(localSyncedChat.id);
      expect(localSyncedRecord?.metadata.policy).toMatchObject({
        egress: 'CIPHERTEXT_ONLY',
        sync: 'CIPHERTEXT_OPT_IN',
      });

      const cloudSyncedChat = await workspace.createChatWithOptions({
        egress: 'APPROVED_CLOUD',
        sync: 'CIPHERTEXT_OPT_IN',
      });
      const cloudSyncedRecord = await workspace.read(cloudSyncedChat.id);
      expect(cloudSyncedRecord?.metadata.policy).toMatchObject({
        egress: 'APPROVED_CLOUD',
        sync: 'CIPHERTEXT_OPT_IN',
      });

      await expect(
        workspace.createChatWithOptions({ egress: 'INVALID_EGRESS' as never }),
      ).rejects.toThrow('POLICY_DENIED');

      // Smart title + APPROVED_CLOUD policy
      const cloudChat = await workspace.createChatWithOptions({
        promptForTitle: 'Can you summarize the Q3 marketing budget summary?',
        egress: 'APPROVED_CLOUD',
      });
      const cloudRecord = await workspace.read(cloudChat.id);
      expect(cloudRecord?.payload.title).toBe('Q3 Marketing Budget Summary');
      expect(cloudRecord?.metadata.policy.egress).toBe('APPROVED_CLOUD');

      // Auto-naming a placeholder chat deterministically (before model is prepared)
      const placeholderChat = await workspace.newChat('New chat');
      await settleBroadcast();
      const namedChat = await workspace.autoNameRecord(
        placeholderChat.id,
        placeholderChat.revision,
        'Can you please explain European VAT filing deadlines?',
      );
      expect(namedChat).toEqual({
        title: 'European VAT Filing Deadlines',
        revision: placeholderChat.revision + 1,
      });

      // Second call on already-named chat or stale revision returns null
      expect(
        await workspace.autoNameRecord(placeholderChat.id, placeholderChat.revision, 'Another title'),
      ).toBeNull();
      expect(
        await workspace.autoNameRecord(placeholderChat.id, namedChat!.revision, 'Another title'),
      ).toBeNull();

      // Auto-naming with on-device model ready refines the title
      const placeholderNote = await workspace.capture({
        kind: 'note',
        title: 'Untitled note',
        tags: [],
        fields: { text: 'Initial draft' },
      });
      await settleBroadcast();
      await workspace.prepareAI(new AbortController().signal, () => {});
      deviceMockState.onRun = async () => ({
        text: 'Refined Engineering Spec',
        observed: 'ON_DEVICE',
        finish: 'STOP',
        blocked: false,
        elapsedMs: 4,
      });
      const namedNote = await workspace.autoNameRecord(
        placeholderNote.receipt.id,
        placeholderNote.receipt.revision,
        'Detailed notes about our distributed lock protocol and indexed storage.',
      );
      expect(namedNote).toEqual({
        title: 'Refined Engineering Spec',
        revision: placeholderNote.receipt.revision + 1,
      });
    } finally {
      workspace.close();
    }
  });
});
