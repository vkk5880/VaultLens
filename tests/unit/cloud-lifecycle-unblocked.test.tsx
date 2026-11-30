// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { GenerativeModel, InferenceSource, type AI } from 'firebase/ai';
import { DeviceAdapter } from '../../src/core/ai/adapters/device';
import { cloudTextAdapter } from '../../src/core/ai/adapters/cloud';
import type { ServiceRegistry } from '../../src/firebase/service-registry';
import type { Payload } from '../../src/core/policy/payload';
import { openKnowledgeDb } from '../../src/core/storage/db';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { createThread, appendExchange } from '../../src/core/knowledge/chats';
import { createOperation } from '../../src/core/contracts/runtime';
import { freezePayload, readPayload } from '../../src/core/policy/payload';
import { Revocation } from '../../src/core/policy/revocation';
import { ResultCommitGuard } from '../../src/core/policy/result-commit';
import type { AdmissionCoordinator } from '../../src/core/policy/egress';

const PROJECT = 'demo-vaultlens';
const PROFILE_ID = 'ad13bf3a-4ba4-4d34-8f41-59e171551df4';

describe('Cloud AI full-lifecycle blocker regression suite', () => {
  it('marks DeviceAdapter.nativeReady false when falling back to local-extractive so Auto routes to Cloud AI', async () => {
    const activation = Object.getOwnPropertyDescriptor(navigator, 'userActivation');
    Object.defineProperty(navigator, 'userActivation', {
      configurable: true,
      value: { isActive: true },
    });
    const fakeAi = {
      app: { options: { apiKey: 'k', projectId: PROJECT, appId: 'a' } },
      backend: { backendType: 'GOOGLE_AI' },
    } as unknown as AI;

    try {
      const adapter = new DeviceAdapter(fakeAi, {
        current: async () => true,
        verified: () => true,
        prepareAllowed: () => true,
      });
      await adapter.prepare(new AbortController().signal, () => {});
      expect(adapter.state).toBe('ready');
      expect(adapter.nativeReady).toBe(false);
    } finally {
      if (activation) Object.defineProperty(navigator, 'userActivation', activation);
      else Reflect.deleteProperty(navigator, 'userActivation');
    }
  });

  it('allows system instructions for visual tools without RAG snippets and skips unactivated Nano downloads in hybrid prepare', async () => {
    const registry = { signal: new AbortController().signal, add: vi.fn() } as unknown as ServiceRegistry;
    const fakeAi = {
      app: { options: { apiKey: 'k', projectId: PROJECT, appId: 'a' } },
      backend: { backendType: 'GOOGLE_AI' },
    } as unknown as AI;

    const initSpy = vi
      .spyOn(GenerativeModel.prototype, 'initializeDeviceModel')
      .mockRejectedValue(new DOMException('Requires user gesture', 'NotAllowedError'));
    const genSpy = vi.spyOn(GenerativeModel.prototype, 'generateContent').mockResolvedValue({
      response: {
        inferenceSource: InferenceSource.IN_CLOUD,
        candidates: [{ finishReason: 'STOP' }],
        text: () => '| Col A | Col B |\n| --- | --- |\n| 1 | 2 |',
      },
    } as never);

    try {
      const adapter = cloudTextAdapter(fakeAi, registry, {
        destination: `https://firebasevertexai.googleapis.com/v1beta/projects/${PROJECT}`,
        backend: 'google-ai',
        project: PROJECT,
        model: 'gemini-4-carbon',
        mode: 'PREFER_IN_CLOUD',
        maxBytes: 131072,
        temperature: 0.2,
        maxOutputTokens: 8192,
        verified: () => true,
        fallbackVerified: () => true,
        allowSystemInstruction: true,
      });

      await adapter.prepare(new AbortController().signal);
      expect(adapter.prepared()).toBe(true);

      const payload: Payload = {
        purpose: 'inference',
        destination: `https://firebasevertexai.googleapis.com/v1beta/projects/${PROJECT}`,
        backend: 'google-ai',
        project: PROJECT,
        model: 'gemini-4-carbon',
        system: 'Include a concise Markdown table when appropriate.',
        query: 'Compare TCP and UDP.',
        history: [],
        snippets: [],
        attachments: [],
        tools: [],
        toolResults: [],
        urls: [],
        headers: {},
        config: {
          mode: 'PREFER_IN_CLOUD',
          grounding: 'none',
          temperature: 0.2,
          maxOutputTokens: 8192,
        },
      };

      const out = await adapter.begin(payload, new AbortController().signal);
      expect(out).toMatchObject({
        observed: 'IN_CLOUD',
        finish: 'STOP',
        blocked: false,
      });
    } finally {
      initSpy.mockRestore();
      genSpy.mockRestore();
    }
  });

  it('commits Cloud AI responses via ResultCommitGuard when coordinator.authorize reads db.budgets inside saveInternal transaction', async () => {
    const locks = {
      request: (_name: string, _options: unknown, work: () => Promise<unknown>) => work(),
    };
    const baseNav = globalThis.navigator;
    vi.stubGlobal(
      'navigator',
      new Proxy(baseNav, {
        get(target, prop) {
          if (prop === 'locks') return locks;
          const v = Reflect.get(target, prop, target);
          return typeof v === 'function' ? v.bind(target) : v;
        },
        has(target, prop) {
          return prop === 'locks' || Reflect.has(target, prop);
        },
      }),
    );

    const db = await openKnowledgeDb(() => {});
    const revocation = new Revocation();
    try {
      const repo = new KnowledgeRepository(db, {
        current: () => true,
        allows: () => true,
        allowsPolicyChange: () => true,
      });
      const createCtx = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: PROFILE_ID,
          policyEpoch: 0,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'capture',
        },
        10000,
        new AbortController().signal,
      );
      const created = await createThread(repo, createCtx, 'Cloud lifecycle chat');
      const policyCtx = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: PROFILE_ID,
          policyEpoch: created.policyEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'mutate',
        },
        10000,
        new AbortController().signal,
      );
      const updated = await repo.changeNormalPolicy(
        policyCtx,
        created.id,
        created.revision,
        1,
        { egress: 'APPROVED_CLOUD', sync: 'NEVER' },
        true,
      );

      const fence = {
        profileId: PROFILE_ID,
        policyEpoch: updated.policyEpoch,
        accountGeneration: 0,
        unlockGeneration: 0,
        runtimeGeneration: 0,
      };
      const inferCtx = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: PROFILE_ID,
          policyEpoch: updated.policyEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'infer',
        },
        10000,
        new AbortController().signal,
      );
      const ticket = revocation.start(inferCtx, fence);
      const candidate = freezePayload(
        {
          purpose: 'inference',
          destination: `https://firebasevertexai.googleapis.com/v1beta/projects/${PROJECT}`,
          backend: 'google-ai',
          project: PROJECT,
          model: 'gemini-4-hydrogen',
          system: '',
          query: 'Explain TLS 1.3',
          history: [],
          snippets: [],
          attachments: [],
          tools: [],
          toolResults: [],
          urls: [],
          headers: {},
          config: {
            mode: 'ONLY_IN_CLOUD',
            grounding: 'none',
            temperature: 0.2,
            maxOutputTokens: 8192,
          },
        },
        131072,
      );

      const coordinator: AdmissionCoordinator = {
        run: (_s, w) => w(),
        current: () => true,
        authorize: () =>
          db.transaction(
            'r',
            [db.settings, db.normalRecords, db.mutationJournal, db.budgets],
            async () => (await db.budgets.count()) >= 0,
          ),
      };
      const guard = new ResultCommitGuard(
        {
          context: inferCtx,
          binding: {
            fence,
            sessionId: '1c5788b4-12d3-48b6-b210-4aba0f509346',
            chatId: created.id,
            configVersion: 1,
            capabilityVersion: 1,
            sources: [],
          },
          candidate,
          token: 'grant-1',
        },
        readPayload(candidate),
        ticket,
        revocation,
        coordinator,
      );

      const mutateCtx = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: PROFILE_ID,
          policyEpoch: updated.policyEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'mutate',
        },
        10000,
        new AbortController().signal,
      );
      const receipt = await appendExchange(
        repo,
        mutateCtx,
        created.id,
        updated.revision,
        'Explain TLS 1.3',
        {
          text: '[Ordinary generation; not live research] TLS 1.3 reduces handshake latency.',
          evidence: [],
          partial: false,
          inference: true,
        },
        guard,
      );
      expect(receipt.revision).toBe(updated.revision + 1);
      expect(guard.committed).toBe(true);
      expect(createElement('div')).toBeTruthy();
      revocation.finish(ticket);
    } finally {
      db.close();
      await db.delete();
      vi.unstubAllGlobals();
    }
  });
});
