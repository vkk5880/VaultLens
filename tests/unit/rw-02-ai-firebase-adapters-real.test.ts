// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp } from 'firebase/app';
import { AIError, AIErrorCode, GenerativeModel, InferenceSource } from 'firebase/ai';
import type { AI } from 'firebase/ai';
import type { FirebaseApp } from 'firebase/app';
import { createOperation } from '../../src/core/contracts/runtime';
import { BoundedAgent } from '../../src/core/ai/agent';
import { InferenceBudget } from '../../src/core/ai/budget';
import { DeviceAdapter } from '../../src/core/ai/adapters/device';
import { DeviceHost } from '../../src/core/ai/device-host';
import {
  DEFAULT_CLOUD_MODEL,
  extractHttpStatus,
  mapAIError,
  normalizeResponse,
  safeResponseText,
} from '../../src/core/ai/adapters/hybrid';
import { cloudTextAdapter } from '../../src/core/ai/adapters/cloud';
import { normalizeGrounding } from '../../src/core/ai/adapters/grounded';
import { onlineCloudMediaAdapter } from '../../src/core/ai/adapters/cloud-media';
import { onlineAggregateAdapter } from '../../src/core/ai/adapters/cloud-aggregate';
import { onlineLiveAdapter } from '../../src/core/ai/adapters/live';
import { LiveMicrophoneCapture, describeMicrophoneError } from '../../src/core/ai/live-audio';
import { LiveSessionController } from '../../src/core/ai/live-session';
import { localAssessmentSchema } from '../../src/core/ai/local-assessment';
import { publicQuestion, rewriteSchema } from '../../src/core/ai/redaction';
import { validateStructured } from '../../src/core/ai/structured-output';
import { PUBLIC_AGGREGATE, publicAggregateTool } from '../../src/core/tools/cloud-aggregate';
import { ToolRegistry } from '../../src/core/tools/registry';
import type { KnowledgeRepository } from '../../src/core/knowledge/repository';
import type { NormalRecord } from '../../src/core/storage/schema';
import type { ServiceRegistry } from '../../src/firebase/service-registry';
import type { FirebaseOnlineController } from '../../src/firebase/online-controller';
import type { Payload } from '../../src/core/policy/payload';
import type { PrivacyRuntime } from '../../src/core/policy/host-runtime';
import type { LiveSpec } from '../../src/core/policy/live-consent';

const PROFILE = '11111111-1111-4111-8111-111111111111';
const NOTE_ID = '22222222-2222-4222-8222-222222222222';
const PROJECT = 'vaultlens-real-test';

function makeCtx(purpose: 'infer' | 'retrieve' | 'mutate' = 'infer') {
  return createOperation(
    {
      operationId: crypto.randomUUID(),
      profileId: PROFILE,
      policyEpoch: 1,
      configVersion: 1,
      capabilityVersion: 1,
      purpose,
    },
    120_000,
    new AbortController().signal,
  );
}

function withActiveNavigator(extra: Record<string, unknown> = {}) {
  const baseNav = globalThis.navigator;
  const patched = new Proxy((baseNav ?? {}) as unknown as Record<string, unknown>, {
    get(target, prop) {
      if (prop in extra) return extra[prop as string];
      if (prop === 'userActivation') return { isActive: true };
      const val = Reflect.get(target, prop, target);
      return typeof val === 'function' ? val.bind(target) : val;
    },
    has(target, prop) {
      return prop in extra || prop === 'userActivation' || Reflect.has(target, prop);
    },
  });
  vi.stubGlobal('navigator', patched);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('rw-02 hybrid error mapping and safe text helpers', () => {
  it('extracts HTTP status from Firebase AIError.customErrorData and maps quota/policy/input errors', () => {
    expect(DEFAULT_CLOUD_MODEL).toBe('gemini-3-flash-preview');
    const err429 = new AIError(AIErrorCode.FETCH_ERROR, 'Too many requests', { status: 429 });
    const err403 = new AIError(AIErrorCode.API_NOT_ENABLED, 'Disabled');
    const err400 = new AIError(AIErrorCode.INVALID_CONTENT, 'Bad request');

    expect(extractHttpStatus(err429)).toBe(429);
    expect(extractHttpStatus(err403)).toBe(403);
    expect(extractHttpStatus(err400)).toBe(400);

    const onFailure = vi.fn();
    expect(() => mapAIError(err429, onFailure)).toThrow('QUOTA');
    expect(onFailure).toHaveBeenCalledWith(429);
    expect(() => mapAIError(err403)).toThrow('POLICY_DENIED');
    expect(() => mapAIError(err400)).toThrow('INVALID_INPUT');
  });

  it('reads response text safely without crashing on blocked empty candidates', () => {
    const blocked = {
      inferenceSource: InferenceSource.IN_CLOUD,
      candidates: [],
      promptFeedback: { safetyRatings: [] },
      text: () => {
        throw new AIError(AIErrorCode.RESPONSE_ERROR, 'Text not available');
      },
    } as unknown as Parameters<typeof normalizeResponse>[0];

    expect(safeResponseText(blocked)).toBe('');
    expect(normalizeResponse(blocked, 'ONLY_IN_CLOUD', performance.now())).toMatchObject({
      text: '',
      observed: 'IN_CLOUD',
      blocked: false,
    });
  });
});

describe('rw-02 real cloud, grounding, media, and aggregate adapters', () => {
  it('defaults cloudTextAdapter model to gemini-3-flash-preview, supports structured schema and streaming, and maps 429 AIError', async () => {
    const registry = { signal: new AbortController().signal, add: vi.fn() } as unknown as ServiceRegistry;
    const fakeAi = {
      app: { options: { apiKey: 'k', projectId: PROJECT, appId: 'a' } } as unknown as FirebaseApp,
      backend: { backendType: 'GOOGLE_AI' },
    } as unknown as AI;

    const adapter = cloudTextAdapter(fakeAi, registry, {
      destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/' + PROJECT,
      backend: 'google-ai',
      project: PROJECT,
      mode: 'ONLY_IN_CLOUD',
      maxBytes: 16384,
      temperature: 0.2,
      maxOutputTokens: 256,
      verified: () => true,
      fallbackVerified: () => false,
    });
    expect(adapter.model).toBe('gemini-3-flash-preview');

    const stream = (async function* () {
      yield { inferenceSource: InferenceSource.IN_CLOUD, candidates: [{ content: { parts: [{ text: 'Hello ' }] } }], text: () => 'Hello ' };
      yield { inferenceSource: InferenceSource.IN_CLOUD, candidates: [{ content: { parts: [{ text: 'world' }] } }], text: () => 'world' };
    })();
    const mockModel = {
      generateContent: vi.fn().mockRejectedValue(new AIError(AIErrorCode.FETCH_ERROR, 'Rate limit', { status: 429 })),
      generateContentStream: vi.fn().mockResolvedValue({
        stream,
        response: Promise.resolve({
          inferenceSource: InferenceSource.IN_CLOUD,
          candidates: [{ finishReason: 'STOP' }],
          text: () => 'Hello world',
        }),
      }),
    };
    const spy = vi.spyOn(GenerativeModel.prototype, 'generateContentStream').mockImplementation(mockModel.generateContentStream as never);
    const genSpy = vi.spyOn(GenerativeModel.prototype, 'generateContent').mockImplementation(mockModel.generateContent as never);

    const payload: Payload = {
      purpose: 'inference',
      destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/' + PROJECT,
      backend: 'google-ai',
      project: PROJECT,
      model: 'gemini-3-flash-preview',
      system: '',
      query: 'Explain TLS',
      history: [],
      snippets: [],
      attachments: [],
      tools: [],
      toolResults: [],
      urls: [],
      headers: {},
      config: { mode: 'ONLY_IN_CLOUD', grounding: 'none', temperature: 0.2, maxOutputTokens: 256 },
    };

    const events: unknown[] = [];
    for await (const ev of adapter.beginStream!(payload, new AbortController().signal)) {
      events.push(ev);
    }
    expect(events).toHaveLength(3);
    expect(events[0]).toEqual({ sequence: 0, kind: 'chunk', data: 'Hello ' });
    expect(events[1]).toEqual({ sequence: 1, kind: 'chunk', data: 'world' });
    expect((events[2] as { kind: string; data: { text: string } }).data.text).toBe('Hello world');

    await expect(adapter.begin(payload, new AbortController().signal)).rejects.toThrow('QUOTA');
    spy.mockRestore();
    genSpy.mockRestore();
  });

  it('normalizes multi-part and thought-bearing Google Search grounding responses', () => {
    const response = {
      inferenceSource: InferenceSource.IN_CLOUD,
      candidates: [
        {
          finishReason: 'STOP',
          content: {
            role: 'model',
            parts: [
              { type: 'text', text: 'internal reasoning', thought: true },
              { type: 'text', text: 'SQLite is ' },
              { type: 'text', text: 'embedded.' },
            ],
          },
          groundingMetadata: {
            searchEntryPoint: { renderedContent: '<div>Google Search</div>' },
            groundingChunks: [{ web: { uri: 'https://sqlite.org/about.html', title: 'SQLite' } }],
            groundingSupports: [
              { segment: { partIndex: 2, startIndex: 0, endIndex: 9, text: 'embedded.' }, groundingChunkIndices: [0] },
            ],
          },
        },
      ],
      text: () => 'SQLite is embedded.',
    } as unknown as Parameters<typeof normalizeGrounding>[0];

    const display = normalizeGrounding(response, 'search', [], true, performance.now());
    expect(display).not.toBeNull();
    expect(display?.segments).toEqual([{ start: 10, end: 19, chunks: [0] }]);
    expect(display?.sources).toEqual([{ url: 'https://sqlite.org/about.html', title: 'SQLite' }]);
  });

  it('streams multimodal inlineData parts via onlineCloudMediaAdapter', async () => {
    const pngBase64 = btoa('\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00');
    const registry = { signal: new AbortController().signal, add: vi.fn() } as unknown as ServiceRegistry;
    const realApp = initializeApp(
      { apiKey: 'AIzaTestKey123', appId: '1:123:web:media', projectId: PROJECT },
      'rw02-media-' + crypto.randomUUID(),
    );
    const controller = {
      withApp: <T>(_s: AbortSignal, fn: (app: FirebaseApp, reg: ServiceRegistry) => T) => fn(realApp, registry),
    } as unknown as FirebaseOnlineController;

    const stream = (async function* () {
      yield { inferenceSource: InferenceSource.IN_CLOUD, candidates: [{ content: { parts: [{ text: '1x1 PNG' }] } }], text: () => '1x1 PNG' };
    })();
    const streamSpy = vi.spyOn(GenerativeModel.prototype, 'generateContentStream').mockResolvedValue({
      stream,
      response: Promise.resolve({
        inferenceSource: InferenceSource.IN_CLOUD,
        candidates: [{ finishReason: 'STOP' }],
        text: () => '1x1 PNG',
      }),
    } as never);

    try {
      const mediaAdapter = onlineCloudMediaAdapter(controller, {
        destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/' + PROJECT,
        backend: 'google-ai',
        project: PROJECT,
        maxBytes: 262144,
        temperature: 0.2,
        maxOutputTokens: 256,
        current: () => true,
        capability: { current: () => true, inspect: vi.fn() },
      });

      const payload: Payload = {
        purpose: 'inference',
        destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/' + PROJECT,
        backend: 'google-ai',
        project: PROJECT,
        model: 'gemini-3-flash-preview',
        system: '',
        query: 'Inspect PNG',
        history: [],
        snippets: [],
        attachments: [{ filename: 'tiny.png', mime: 'image/png', base64: pngBase64, metadata: { description: 'tiny' } }],
        tools: [],
        toolResults: [],
        urls: [],
        headers: {},
        config: { mode: 'ONLY_IN_CLOUD', grounding: 'none', temperature: 0.2, maxOutputTokens: 256 },
      };

      const events: unknown[] = [];
      for await (const ev of mediaAdapter.beginStream!(payload, new AbortController().signal)) {
        events.push(ev);
      }
      expect(streamSpy).toHaveBeenCalledTimes(1);
      const passedParts = streamSpy.mock.calls[0]?.[0] as Array<{ type: string; inlineData?: { mimeType: string; data: string } }>;
      expect(passedParts[1]).toEqual({ type: 'inlineData', inlineData: { mimeType: 'image/png', data: pngBase64 } });
      expect((events.at(-1) as { data: { text: string } }).data.text).toBe('1x1 PNG');
    } finally {
      await deleteApp(realApp);
    }
  });

  it('handles aggregate tool proposals via onlineAggregateAdapter', async () => {
    const registry = { signal: new AbortController().signal, add: vi.fn() } as unknown as ServiceRegistry;
    const realApp = initializeApp(
      { apiKey: 'AIzaTestKey123', appId: '1:123:web:agg', projectId: PROJECT },
      'rw02-agg-' + crypto.randomUUID(),
    );
    const controller = {
      withApp: <T>(_s: AbortSignal, fn: (app: FirebaseApp, reg: ServiceRegistry) => T) => fn(realApp, registry),
    } as unknown as FirebaseOnlineController;

    const genSpy = vi.spyOn(GenerativeModel.prototype, 'generateContent').mockResolvedValue({
      response: {
        inferenceSource: InferenceSource.IN_CLOUD,
        candidates: [{ finishReason: 'STOP' }],
        functionCalls: () => [{ name: PUBLIC_AGGREGATE, args: { column: 'spend', operation: 'sum' } }],
        text: () => '',
      },
    } as never);

    try {
      const adapter = onlineAggregateAdapter(controller, {
        destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/' + PROJECT,
        backend: 'google-ai',
        project: PROJECT,
        temperature: 0,
        maxOutputTokens: 512,
        current: () => true,
      });

      const payload: Payload = {
        purpose: 'tool-followup',
        destination: 'https://firebasevertexai.googleapis.com/v1beta/projects/' + PROJECT,
        backend: 'google-ai',
        project: PROJECT,
        model: 'gemini-3-flash-preview',
        system: '',
        query: 'Total spend?',
        history: [],
        snippets: [],
        attachments: [],
        tools: [publicAggregateTool([{ alias: 'spend', column: 'c1', type: 'decimal', publicConfirmed: true }])],
        toolResults: [],
        urls: [],
        headers: {},
        config: { mode: 'ONLY_IN_CLOUD', grounding: 'none', temperature: 0, maxOutputTokens: 512 },
      };

      const res = await adapter.begin(payload, new AbortController().signal);
      expect(res).toEqual({ proposal: { column: 'spend', operation: 'sum' } });
      expect(genSpy).toHaveBeenCalledTimes(1);
    } finally {
      await deleteApp(realApp);
    }
  });
});

describe('rw-02 DeviceAdapter & DeviceHost (Chrome Prompt API + zero-network local extractive responder)', () => {
  it('works with zero Firebase config and no Chrome LanguageModel hardware to answer math, chat, and retrieve/cite local notes', async () => {
    withActiveNavigator();
    const host = new DeviceHost(
      {
        config: { state: 'disabled', reason: 'INVALID_CONFIG' },
        preparedOffline: () => true,
        current: () => true,
        structured: () => true,
      },
      async () => true,
    );
    const progressValues: number[] = [];
    await host.prepare(new AbortController().signal, p => progressValues.push(p));
    expect(host.state).toBe('ready');
    expect(progressValues).toEqual([1]);

    const ctx = makeCtx();
    // 1. Streaming local chat & arithmetic
    const streamed: string[] = [];
    const mathRes = await host.stream(
      ctx,
      JSON.stringify({ instruction: 'Answer locally', history: [], question: 'What is 15% of 200?' }),
      new AbortController().signal,
      10_000,
      chunk => {
        streamed.push(chunk);
      },
    );
    expect(mathRes.observed).toBe('ON_DEVICE');
    expect(mathRes.text).toContain('30');
    expect(streamed.join('')).toBe(mathRes.text);

    // 2. Structured assessment & rewrite
    const assessed = await host.runStructured(
      ctx,
      'assessment',
      JSON.stringify({ instruction: 'Classify', question: 'What did my Q1 budget note say?' }),
      new AbortController().signal,
      10_000,
    );
    expect(validateStructured(assessed, localAssessmentSchema).status).toBe('valid');

    const rewritten = await host.runStructured(
      ctx,
      'rewrite',
      JSON.stringify({ instruction: 'Rewrite', data: 'Contact alice@acme.com about Acme Corp contract renewal', omit: ['Acme Corp'] }),
      new AbortController().signal,
      10_000,
    );
    const validatedRewrite = validateStructured(rewritten, rewriteSchema);
    expect(validatedRewrite.status).toBe('valid');
    if (validatedRewrite.status === 'valid') {
      expect(publicQuestion(validatedRewrite.value.question, ['Acme Corp'])).toBe(true);
    }

    // 3. End-to-end BoundedAgent retrieving and citing a real local workspace note
    const note: NormalRecord = {
      metadata: {
        schemaVersion: 1,
        id: NOTE_ID,
        profileId: PROFILE,
        revision: 1,
        kind: 'note',
        policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        state: 'active',
        lineage: [],
        origin: 'captured',
      },
      payload: {
        title: 'Q1 Budget Policy',
        tags: ['finance'],
        capturedAt: '2026-01-01T00:00:00.000Z',
        fields: { text: 'Department travel budgets require director approval above 1500 USD.' },
        mime: null,
        hash: null,
      },
    };
    const repo = {
      read: vi.fn(async (_c: unknown, id: string) => (id === NOTE_ID ? note : null)),
      scanLocal: vi.fn(async () => ({ records: [note], partial: false })),
      assertEpoch: vi.fn(async () => {}),
    } as unknown as KnowledgeRepository;
    const registry = new ToolRegistry(ctx, repo, {
      current: async () => true,
      modelReadVerified: () => true,
      propose: vi.fn(),
    });
    const agent = new BoundedAgent({
      context: ctx,
      budget: new InferenceBudget(ctx),
      tools: registry,
      current: async () => true,
      local: (c, p, s, t) => host.runStructured(c, 'plan', p, s, t),
    });
    const agentResult = await agent.run('What does the Q1 Budget Policy require?');
    expect(agentResult.status).toBe('complete');
    if (agentResult.status === 'complete') {
      expect(agentResult.text).toContain('1500 USD');
      expect(agentResult.citations.map(c => c.id)).toEqual([NOTE_ID]);
    }

    await host.close();
  });

  it('uses self.ai.languageModel when globalThis.LanguageModel is absent and destroys session on invalidate', async () => {
    withActiveNavigator();
    const destroy = vi.fn();
    const prompt = vi.fn().mockResolvedValue('On-device Chrome AI reply');
    vi.stubGlobal('ai', {
      languageModel: {
        availability: vi.fn().mockResolvedValue('available'),
        create: vi.fn().mockResolvedValue({ prompt, destroy }),
      },
    });

    const adapter = new DeviceAdapter(null, {
      current: async () => true,
      verified: () => true,
      prepareAllowed: () => true,
    });
    await adapter.prepare(new AbortController().signal, () => {});
    const res = await adapter.run(makeCtx(), 'Hello');
    expect(res).toMatchObject({ text: 'On-device Chrome AI reply', observed: 'ON_DEVICE', finish: 'STOP' });
    adapter.invalidate();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe('rw-02 Live adapter, microphone capture, and session teardown/error reporting', () => {
  it('allows reopening onlineLiveAdapter after closing and splits oversized PCM chunks', async () => {
    const closeSession = vi.fn().mockResolvedValue(undefined);
    const largePcmBytes = new Uint8Array(60000);
    let raw = '';
    for (let i = 0; i < largePcmBytes.length; i++) raw += String.fromCharCode(largePcmBytes[i]!);
    const largeBase64 = btoa(raw);
    expect(largeBase64.length).toBeGreaterThan(64000);

    const fakeSession = {
      sendAudioRealtime: vi.fn().mockResolvedValue(undefined),
      receive: async function* () {
        yield {
          type: 'serverContent',
          modelTurn: { parts: [{ type: 'inlineData', inlineData: { mimeType: 'audio/pcm;rate=24000', data: largeBase64 } }] },
          turnComplete: true,
        };
      },
      close: closeSession,
    };
    const registry = { signal: new AbortController().signal, add: vi.fn() } as unknown as ServiceRegistry;
    const realApp = initializeApp(
      { apiKey: 'AIzaTestKey123', appId: '1:123:web:live', projectId: PROJECT },
      'rw02-live-' + crypto.randomUUID(),
    );
    const controller = {
      withApp: <T>(_s: AbortSignal, fn: (app: FirebaseApp, reg: ServiceRegistry) => T) => fn(realApp, registry),
    } as unknown as FirebaseOnlineController;

    const liveMod = await import('firebase/ai');
    const connectSpy = vi.spyOn(liveMod.LiveGenerativeModel.prototype, 'connect').mockResolvedValue(fakeSession as never);

    try {
      const live = onlineLiveAdapter(controller, {
        destination: 'https://generativelanguage.googleapis.com/',
        backend: 'google-ai',
        project: PROJECT,
        model: 'gemini-2.5-flash',
        maxBytes: 1_048_576,
        maxFrames: 100,
        verified: () => true,
      });
      const spec: LiveSpec = {
        destination: 'https://generativelanguage.googleapis.com/',
        backend: 'google-ai',
        project: PROJECT,
        model: 'gemini-2.5-flash',
        durationMs: 60_000,
        maxBytes: 1_048_576,
        maxFrames: 100,
        tools: [],
        microphone: true,
        camera: false,
        automaticResume: false,
      };

      const ch1 = await live.adapter.open(spec, new AbortController().signal);
      const events: Array<{ data: unknown }> = [];
      await live.read(new AbortController().signal, async ev => {
        events.push(ev);
        return true;
      });
      expect(events.length).toBeGreaterThanOrEqual(3); // 2 split PCM chunks + turnComplete
      expect(closeSession).toHaveBeenCalledTimes(1);
      ch1.close();

      // Must be able to open a second session cleanly on the same adapter & registry
      const ch2 = await live.adapter.open(spec, new AbortController().signal);
      expect(connectSpy).toHaveBeenCalledTimes(2);
      ch2.close();
      await live.close();
    } finally {
      await deleteApp(realApp);
    }
  });

  it('captures microphone PCM via getUserMedia and tears down tracks & AudioContext on stop()', async () => {
    const trackStop = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: trackStop }] };
    const getUserMedia = vi.fn().mockResolvedValue(fakeStream);
    withActiveNavigator({ mediaDevices: { getUserMedia } });

    let audioProcessHandler: ((event: { inputBuffer: { getChannelData: (c: number) => Float32Array } }) => void) | null = null;
    const ctxClose = vi.fn().mockResolvedValue(undefined);
    const disconnect = vi.fn();
    class FakeAudioContext {
      sampleRate = 16000;
      state = 'running';
      destination = {};
      resume = vi.fn().mockResolvedValue(undefined);
      createMediaStreamSource = vi.fn(() => ({ connect: vi.fn(), disconnect }));
      createScriptProcessor = vi.fn(() => ({
        connect: vi.fn(),
        disconnect,
        set onaudioprocess(fn: typeof audioProcessHandler) {
          audioProcessHandler = fn;
        },
        get onaudioprocess() {
          return audioProcessHandler;
        },
      }));
      createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect }));
      close = ctxClose;
    }
    vi.stubGlobal('AudioContext', FakeAudioContext);

    const frames: Uint8Array[] = [];
    const mic = await LiveMicrophoneCapture.start({
      onFrame: bytes => {
        frames.push(bytes);
      },
    });
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    audioProcessHandler!({ inputBuffer: { getChannelData: () => new Float32Array(320).fill(0.25) } });
    await Promise.resolve();
    expect(frames.length).toBe(1);
    expect(frames[0]!.length).toBe(640);

    await mic.stop();
    expect(trackStop).toHaveBeenCalledTimes(1);
    expect(ctxClose).toHaveBeenCalledTimes(1);
    expect(disconnect).toHaveBeenCalled();
  });

  it('reports clear errors in LiveSessionController when online session is inactive or microphone permission is denied', async () => {
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    withActiveNavigator({
      locks: { request: (_n: string, _o: unknown, fn: (lock: object) => Promise<void>) => fn({}) },
      mediaDevices: {
        getUserMedia: vi.fn().mockRejectedValue(new DOMException('Permission denied', 'NotAllowedError')),
      },
    });

    const errors: string[] = [];
    const states: string[] = [];
    const runtimeStrict = {
      strict: { state: 'STRICT_READY' },
    } as unknown as PrivacyRuntime;
    const ctrlStrict = new LiveSessionController(
      runtimeStrict,
      'live-1',
      async () => {},
      s => states.push(s),
      () => {},
      msg => errors.push(msg),
    );
    const spec: LiveSpec = {
      destination: 'https://generativelanguage.googleapis.com/',
      backend: 'google-ai',
      project: PROJECT,
      model: 'gemini-2.5-flash',
      durationMs: 60_000,
      maxBytes: 1_048_576,
      maxFrames: 100,
      tools: [],
      microphone: true,
      camera: false,
      automaticResume: false,
    };
    await expect(ctrlStrict.start(spec, true, new AbortController().signal)).rejects.toThrow('POLICY_DENIED');
    expect(ctrlStrict.errorMessage).toContain('active online session');

    expect(describeMicrophoneError(new DOMException('Denied', 'NotAllowedError'))).toContain('Microphone access was denied');
    expect(await ctrlStrict.enableMicrophone(true)).toBe(false);
    expect(ctrlStrict.errorMessage).toContain('active online Live session');
    expect(errors.length).toBeGreaterThanOrEqual(2);
  });
});
