// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InferenceMode, InferenceSource } from 'firebase/ai';
import { LocalWorkspace } from '@web/core/knowledge/local-workspace';
import { openKnowledgeDb } from '@web/core/storage/db';
import { readEpoch } from '@web/core/storage/transactions';
import { ServiceRegistry } from '@web/firebase/service-registry';
import {
  clearExtensionAppCheckDebugToken,
  ensureExtensionAppCheck,
  getExtensionAppCheckDebugToken,
  setExtensionAppCheckDebugToken,
} from '../../src/host/extension-app-check';
import {
  readShellStatus,
  strictShellBarrier,
} from '../../src/host/extension-context-barrier';
import { createExtensionWorkspaceRelease } from '../../src/host/extension-release';
import {
  configureExtensionAuthBridge,
  prepareAccountSelectionAdapter,
  prepareSessionServices,
} from '../../src/host/extension-session-auth';
import { createExtensionFirebaseHost } from '../../src/host/firebase-host';
import {
  cloudTextAdapter,
  createExtensionHybridAiEngine,
} from '../../src/host/firebase-ai-hybrid';
import { ExtensionHybridAiPanel } from '../../src/ui/ExtensionHybridAiPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const EXT_ORIGIN = `chrome-extension://${EXT_ID}`;

const CONFIGURED_ENV: Readonly<Record<string, unknown>> = {
  VITE_FIREBASE_API_KEY: 'AIza' + 'D'.repeat(35),
  VITE_FIREBASE_APP_ID: '1:123456789012:web:0000000000000000000000',
  VITE_FIREBASE_PROJECT_ID: 'demo-vaultlens',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-vaultlens.firebaseapp.com',
  VITE_FIREBASE_ENV: 'prod',
  VITE_FIREBASE_PROD_PROJECT: 'demo-vaultlens',
  VITE_VAULTLENS_ONLINE_VERIFIED: 'true',
  VITE_VAULTLENS_DEVICE_VERIFIED: 'true',
  VITE_VAULTLENS_DEVICE_STRUCTURED_VERIFIED: 'true',
  VITE_VAULTLENS_DEVICE_IMAGE_VERIFIED: 'true',
  VITE_VAULTLENS_HYBRID_FALLBACK_VERIFIED: 'true',
  VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED: 'true',
  VITE_VAULTLENS_SYNC_VERIFIED: 'true',
  VITE_VAULTLENS_BACKUP_VERIFIED: 'true',
  VITE_VAULTLENS_OFFICE_VERIFIED: 'true',
  VITE_VAULTLENS_LIVE_VERIFIED: 'true',
  VITE_VAULTLENS_GROUNDING_VERIFIED: 'true',
  VITE_VAULTLENS_CLOUD_MEDIA_VERIFIED: 'true',
  VITE_VAULTLENS_CLOUD_AGGREGATE_VERIFIED: 'true',
  VITE_VAULTLENS_VERIFIED_MODELS:
    'gemini-3-flash-preview,gemini-3.1-flash-lite-preview,gemini-3.1-pro-preview',
};

const firebaseAiMocks = vi.hoisted(() => ({
  getGenerativeModel: vi.fn(),
  getLiveGenerativeModel: vi.fn(),
  getTemplateGenerativeModel: vi.fn(),
}));

vi.mock('firebase/ai', async importOriginal => {
  const actual = await importOriginal<typeof import('firebase/ai')>();
  return {
    ...actual,
    getGenerativeModel: (...args: unknown[]) =>
      firebaseAiMocks.getGenerativeModel(...args),
    getLiveGenerativeModel: (...args: unknown[]) =>
      firebaseAiMocks.getLiveGenerativeModel(...args),
    getTemplateGenerativeModel: (...args: unknown[]) =>
      firebaseAiMocks.getTemplateGenerativeModel(...args),
  };
});

function installWebLocks(): void {
  Object.defineProperty(globalThis, 'isSecureContext', {
    configurable: true,
    value: true,
  });
  const queues = new Map<string, Promise<unknown>>();
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      request: (
        name: string,
        second: unknown,
        third?: (lock: unknown) => Promise<unknown>,
      ) => {
        const cb =
          typeof second === 'function'
            ? (second as (lock: unknown) => Promise<unknown>)
            : third;
        if (!cb) return Promise.resolve(undefined);
        const prev = queues.get(name) ?? Promise.resolve();
        const next = prev.then(() => cb({}));
        queues.set(
          name,
          next.then(
            () => undefined,
            () => undefined,
          ),
        );
        return next;
      },
    },
  });
}

describe('EXT06.01 — Unblocked MV3 Features & Complete Firebase AI Logic SDK Hybrid Suite', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  beforeEach(async () => {
    installWebLocks();
    firebaseAiMocks.getGenerativeModel.mockReset();
    firebaseAiMocks.getLiveGenerativeModel.mockReset();
    firebaseAiMocks.getTemplateGenerativeModel.mockReset();
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: EXT_ID,
        getURL: (p: string) => `${EXT_ORIGIN}/${p.replace(/^\/+/, '')}`,
      },
    };
    await Dexie.delete('vaultlens-knowledge');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    delete (globalThis as { LanguageModel?: unknown }).LanguageModel;
    if (originalChrome !== undefined) {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    } else {
      delete (globalThis as { chrome?: unknown }).chrome;
    }
    await Dexie.delete('vaultlens-knowledge');
  });

  it('verifies strictShellBarrier and readShellStatus transition LocalWorkspace to STRICT_READY under chrome-extension:// without a web ServiceWorker', async () => {
    const shell = await readShellStatus(new AbortController().signal);
    expect(shell.ready).toBe(true);

    const db = await openKnowledgeDb(() => {});
    try {
      const epoch = await readEpoch(db);
      const receipt = await strictShellBarrier(db, () => true).verify(
        epoch,
        new AbortController().signal,
      );
      expect(receipt).toEqual({
        epoch,
        allContextsClosed: true,
        strictShellReady: true,
      });
    } finally {
      db.close();
    }

    let deviceOnly = true;
    const bundle = createExtensionWorkspaceRelease(CONFIGURED_ENV, undefined, {
      isDeviceOnly: () => deviceOnly,
    });

    const ws = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      undefined,
      bundle.transitionVerified,
      bundle.recoveryVerified,
      bundle.release,
    );
    try {
      const strict = await ws.enforceDeviceOnly();
      expect(strict).toBe('STRICT_READY');
      expect(ws.strictState).toBe('STRICT_READY');

      // While Device Only is ON, cloud/sync/live are gated off (0 egress) while local AI & video/image release gates work
      expect(ws.cloudAIAvailable).toBe(false);
      expect(ws.syncEnabled).toBe(false);
      expect(ws.liveAvailable).toBe(false);
      expect(ws.aiAvailable).toBe(true);
      expect(ws.attachmentAvailable('video')).toBe(true);
      expect(bundle.release.attachments?.current('image')).toBe(true);

      Object.defineProperty(globalThis.navigator, 'userActivation', {
        configurable: true,
        value: { isActive: true, hasBeenActive: true },
      });
      await ws.prepareAI(new AbortController().signal, () => {});
      expect(ws.aiState).toBe('ready');
      expect(ws.attachmentAvailable('image')).toBe(true);

      // Flipping ExtensionSurfaceBar to Hybrid Ready immediately unlocks every Cloud & Hybrid gate
      deviceOnly = false;
      expect(ws.cloudAIAvailable).toBe(true);
      expect(ws.cloudGroundingAvailable).toBe(true);
      expect(ws.cloudMediaAvailable).toBe(true);
      expect(ws.cloudAggregateAvailable).toBe(true);
      expect(ws.liveAvailable).toBe(true);
      expect(ws.syncEnabled).toBe(true);
      expect(ws.modelDownloadAvailable).toBe(true);
      expect(bundle.release.inference?.cloud?.fallbackVerified('PREFER_ON_DEVICE')).toBe(
        true,
      );
      expect(bundle.release.inference?.cloud?.fallbackVerified('PREFER_IN_CLOUD')).toBe(
        true,
      );
      expect(bundle.release.target.verifiedModels).toContain('gemini-3.5-flash-lite');
    } finally {
      ws.close();
    }
  });

  it('keeps cloudTextAdapter immediately prepared for PREFER_ON_DEVICE & PREFER_IN_CLOUD even when Chrome Nano 4 is absent', async () => {
    firebaseAiMocks.getGenerativeModel.mockReturnValue({
      initializeDeviceModel: vi.fn(async () => {
        throw new Error('LanguageModel unavailable');
      }),
      generateContent: vi.fn(async () => ({
        response: {
          inferenceSource: InferenceSource.IN_CLOUD,
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Cloud fallback reply' }] } }],
          text: () => 'Cloud fallback reply',
        },
      })),
    });

    const registry = new ServiceRegistry();
    const adapter = cloudTextAdapter({} as never, registry, {
      destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/demo-vaultlens',
      backend: 'google-ai',
      project: 'demo-vaultlens',
      model: 'gemini-3.5-flash-lite',
      mode: 'PREFER_ON_DEVICE',
      maxBytes: 16384,
      temperature: 0.2,
      maxOutputTokens: 1024,
      verified: () => true,
      fallbackVerified: () => true,
    });

    expect(adapter.prepared()).toBe(true);
    await expect(adapter.prepare(new AbortController().signal)).resolves.toBeUndefined();
    expect(adapter.prepared()).toBe(true);
    expect(firebaseAiMocks.getGenerativeModel).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ mode: InferenceMode.PREFER_ON_DEVICE }),
    );
    await registry.dispose();
  });

  it('executes complete Firebase AI Logic SDK features: Auto Hybrid (Nano 4 + Cloud), Function Calling, Grounding, Multimodal, Structured JSON, countTokens, Templates, and Live', async () => {
    const firebaseHost = createExtensionFirebaseHost({
      env: CONFIGURED_ENV,
      runtimeOrigin: EXT_ORIGIN,
    });

    const engine = createExtensionHybridAiEngine({
      firebaseHost,
      aiFactory: async () => ({ app: { name: 'mock' } }) as never,
      workspaceTools: {
        async searchNotes() {
          return [{ title: 'Q4 Budget Note', excerpt: 'Approved cap is $250.00' }];
        },
      },
    });

    // 1. Cold-boot Device Only: 0 Firebase SDK calls; uses Chrome Nano 4 when present or local-extractive
    (globalThis as { LanguageModel?: unknown }).LanguageModel = {
      availability: async () => 'available',
      create: async () => ({
        prompt: async (q: string) => `Nano4 local answer for: ${q}`,
        destroy: () => {},
      }),
    };
    const localNanoRes = await engine.generateHybrid({
      prompt: 'Summarize local architecture',
    });
    expect(localNanoRes.observedSource).toBe('ON_DEVICE');
    expect(localNanoRes.sdkMode).toBe('ONLY_ON_DEVICE');
    expect(localNanoRes.text).toContain('Nano4 local answer');
    expect(firebaseAiMocks.getGenerativeModel).not.toHaveBeenCalled();

    // Cloud-only features fail closed while Device Only is ON
    await expect(engine.countPromptTokens('hello')).rejects.toThrow('POLICY_DENIED');
    await expect(engine.openLiveSession()).rejects.toThrow('POLICY_DENIED');
    await expect(
      engine.generateHybrid({ prompt: 'test', mode: 'only-in-cloud' }),
    ).rejects.toThrow('POLICY_DENIED');

    // 2. Switch to Hybrid Ready -> Auto Hybrid uses Firebase SDK InferenceMode.PREFER_ON_DEVICE
    delete (globalThis as { LanguageModel?: unknown }).LanguageModel;
    await firebaseHost.setDeviceOnly(false);

    firebaseAiMocks.getGenerativeModel.mockImplementation((_ai, opts: { mode?: string }) => ({
      generateContent: vi.fn(async () => ({
        response: {
          inferenceSource:
            opts?.mode === InferenceMode.ONLY_ON_DEVICE
              ? InferenceSource.ON_DEVICE
              : InferenceSource.IN_CLOUD,
          candidates: [
            {
              finishReason: 'STOP',
              groundingMetadata: {
                groundingChunks: [
                  { web: { title: 'Firebase AI Docs', uri: 'https://firebase.google.com/docs/ai-logic' } },
                ],
              },
            },
          ],
          functionCalls: () => [],
          text: () => 'Seamless hybrid response from Firebase AI Logic SDK',
        },
      })),
      countTokens: vi.fn(async () => ({ totalTokens: 19 })),
    }));

    const autoHybridRes = await engine.generateHybrid({
      prompt: 'Explain hybrid inference fallback',
      mode: 'auto-hybrid',
    });
    expect(autoHybridRes.sdkMode).toBe('PREFER_ON_DEVICE');
    expect(autoHybridRes.observedSource).toBe('IN_CLOUD');
    expect(autoHybridRes.text).toContain('Seamless hybrid response');

    // 3. Function Calling (`FunctionCallingMode.AUTO` + `calculate_decimal` tool)
    let callTurn = 0;
    firebaseAiMocks.getGenerativeModel.mockReturnValueOnce({
      generateContent: vi.fn(async () => {
        callTurn += 1;
        if (callTurn === 1) {
          return {
            response: {
              inferenceSource: InferenceSource.IN_CLOUD,
              functionCalls: () => [
                {
                  name: 'calculate_decimal',
                  args: { left: 125.5, right: 74.5, operator: 'add' },
                },
              ],
              text: () => '',
            },
          };
        }
        return {
          response: {
            inferenceSource: InferenceSource.IN_CLOUD,
            functionCalls: () => [],
            text: () => 'Exact total is 200',
          },
        };
      }),
    });

    const toolRes = await engine.generateHybrid({
      prompt: 'Add 125.5 and 74.5',
      enableLocalTools: true,
    });
    expect(toolRes.toolCallsExecuted).toEqual(['calculate_decimal']);
    expect(toolRes.text).toBe('Exact total is 200');

    // 4. Structured JSON Output (`Schema.object`)
    firebaseAiMocks.getGenerativeModel.mockReturnValueOnce({
      generateContent: vi.fn(async () => ({
        response: {
          inferenceSource: InferenceSource.ON_DEVICE,
          text: () =>
            JSON.stringify({
              summary: 'Hybrid architecture verified',
              keyPoints: ['Zero cold-boot egress', 'Auto Nano 4 + Cloud fallback'],
              actionItems: ['Ship MV3 bundle'],
              sentiment: 'positive',
            }),
        },
      })),
    });
    const structured = await engine.extractStructuredTakeaways(
      'VaultLens uses Nano 4 on device and Gemini Cloud fallback.',
    );
    expect(structured.observedSource).toBe('ON_DEVICE');
    expect(structured.summary).toBe('Hybrid architecture verified');
    expect(structured.sentiment).toBe('positive');

    // 5. Multimodal inlineData + countTokens + Server Template + Live Session
    firebaseAiMocks.getGenerativeModel.mockReturnValue({
      generateContent: vi.fn(async () => ({
        response: {
          inferenceSource: InferenceSource.IN_CLOUD,
          functionCalls: () => [],
          text: () => 'Analyzed PNG diagram',
        },
      })),
      countTokens: vi.fn(async () => ({ totalTokens: 42 })),
    });
    const pngFile = new File([new Uint8Array([137, 80, 78, 71])], 'diagram.png', {
      type: 'image/png',
    });
    Object.defineProperty(pngFile, 'arrayBuffer', {
      value: async () => new Uint8Array([137, 80, 78, 71]).buffer,
    });
    const mediaRes = await engine.generateHybrid({
      prompt: 'Describe this diagram',
      mediaFiles: [pngFile],
    });
    expect(mediaRes.text).toBe('Analyzed PNG diagram');

    expect(await engine.countPromptTokens('Count these tokens')).toEqual({
      totalTokens: 42,
    });

    firebaseAiMocks.getTemplateGenerativeModel.mockReturnValueOnce({
      generateContent: vi.fn(async () => ({
        response: { text: () => 'Rendered template output' },
      })),
    });
    expect(await engine.runServerTemplate('summary-v1', { topic: 'MV3' })).toBe(
      'Rendered template output',
    );

    const mockLiveSession = { close: vi.fn() };
    firebaseAiMocks.getLiveGenerativeModel.mockReturnValueOnce({
      connect: vi.fn(async () => mockLiveSession),
    });
    expect(await engine.openLiveSession()).toBe(mockLiveSession);
  });

  it('bridges Account & sync selection via firebase/auth/web-extension without remote popups', async () => {
    const disposeBridge = configureExtensionAuthBridge({
      isDeviceOnly: () => false,
    });
    const registry = new ServiceRegistry();
    try {
      const services = await prepareSessionServices();
      expect(typeof services.auth).toBe('function');

      const fakeUser = {
        uid: 'google-ext-uid-1',
        isAnonymous: false,
        providerData: [{ providerId: 'google.com' }],
      };
      const fakeAuth = { currentUser: fakeUser } as never;
      let capturedOutcome: unknown = null;
      const adapter = await prepareAccountSelectionAdapter(
        fakeAuth,
        registry,
        'https://identitytoolkit.googleapis.com/v1/projects/demo-vaultlens',
        outcome => {
          capturedOutcome = outcome;
        },
      );
      const res = await adapter.begin(
        {
          purpose: 'account-select',
          destination:
            'https://identitytoolkit.googleapis.com/v1/projects/demo-vaultlens',
          provider: 'google.com',
        },
        new AbortController().signal,
      );
      expect(res).toEqual({ status: 'complete' });
      expect(capturedOutcome).toEqual({
        status: 'selected',
        identity: { uid: 'google-ext-uid-1', provider: 'google.com', anonymous: false },
      });
    } finally {
      disposeBridge();
      await registry.dispose();
    }
  });

  it('renders ExtensionHybridAiPanel, executes Auto Hybrid, saves to Notes, and scrubs output on Vault Lock', async () => {
    const firebaseHost = createExtensionFirebaseHost({
      env: CONFIGURED_ENV,
      runtimeOrigin: EXT_ORIGIN,
    });
    await firebaseHost.setDeviceOnly(false);

    firebaseAiMocks.getGenerativeModel.mockReturnValue({
      generateContentStream: vi.fn(async () => ({
        stream: (async function* () {
          yield { text: () => 'CONFIDENTIAL_HYBRID_RESULT_77' };
        })(),
        response: Promise.resolve({
          inferenceSource: InferenceSource.ON_DEVICE,
          candidates: [{ finishReason: 'STOP' }],
          text: () => 'CONFIDENTIAL_HYBRID_RESULT_77',
        }),
      })),
    });

    const engine = createExtensionHybridAiEngine({
      firebaseHost,
      aiFactory: async () => ({}) as never,
    });

    const savedNotes: Array<{ title: string; markdown: string }> = [];
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          <ExtensionHybridAiPanel
            engine={engine}
            deviceOnly={false}
            lockEpoch={1}
            defaultOpen
            seedPrompt="Summarize architecture"
            onSaveNote={async (title, markdown) => {
              savedNotes.push({ title, markdown });
            }}
          />,
        );
      });

      const runBtn = container.querySelector(
        '[data-testid="ext-hybrid-run-btn"]',
      ) as HTMLButtonElement;
      expect(runBtn).not.toBeNull();

      await act(async () => {
        runBtn.click();
      });

      await vi.waitFor(() => {
        expect(container.textContent).toContain('CONFIDENTIAL_HYBRID_RESULT_77');
        expect(
          container.querySelector('[data-testid="ext-hybrid-observed-source"]')
            ?.textContent,
        ).toBe('ON_DEVICE');
        expect(
          container.querySelector('[data-testid="ext-hybrid-sdk-mode"]')?.textContent,
        ).toBe('PREFER_ON_DEVICE');
      });

      const saveBtn = container.querySelector(
        '[data-testid="ext-hybrid-save-note-btn"]',
      ) as HTMLButtonElement;
      await act(async () => {
        saveBtn.click();
      });
      expect(savedNotes).toHaveLength(1);
      expect(savedNotes[0]?.markdown).toBe('CONFIDENTIAL_HYBRID_RESULT_77');

      // Advance lockEpoch -> immediate zero-leak wipe of prompt and output
      await act(async () => {
        root.render(
          <ExtensionHybridAiPanel
            engine={engine}
            deviceOnly={false}
            lockEpoch={2}
            defaultOpen
          />,
        );
      });

      expect(container.innerHTML).not.toContain('CONFIDENTIAL_HYBRID_RESULT_77');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });

  it('exchanges a runtime session App Check debug token via MV3 CustomProvider without bundling secrets', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ token: 'appcheck.jwt.demo', ttl: '3600s' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const { deleteApp, initializeApp } = await import('firebase/app');
    const mockApp = initializeApp(
      {
        projectId: 'demo-vaultlens',
        appId: '1:123456789012:web:0000000000000000000000',
        apiKey: 'AIzaTestKey',
      },
      'ext-app-check-test',
    );

    try {
      await clearExtensionAppCheckDebugToken();
      expect(await getExtensionAppCheckDebugToken()).toBe('');

      expect(await ensureExtensionAppCheck(mockApp)).toBeNull();

      await setExtensionAppCheckDebugToken('00000000-0000-4000-8000-000000000001');
      expect(await getExtensionAppCheckDebugToken()).toBe('00000000-0000-4000-8000-000000000001');

      const appCheck = await ensureExtensionAppCheck(mockApp);
      expect(appCheck).not.toBeNull();

      const { getToken } = await import('firebase/app-check');
      const result = await getToken(appCheck!);
      expect(result.token).toBe('appcheck.jwt.demo');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(String(fetchSpy.mock.calls[0]?.[0])).toContain(':exchangeDebugToken?key=AIzaTestKey');
    } finally {
      await clearExtensionAppCheckDebugToken();
      await deleteApp(mockApp).catch(() => undefined);
      fetchSpy.mockRestore();
    }
  });
});
