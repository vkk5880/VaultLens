import {
  FunctionCallingMode,
  getGenerativeModel,
  getLiveGenerativeModel,
  getTemplateGenerativeModel,
  InferenceMode,
  InferenceSource,
  ResponseModality,
  Schema,
  type AI,
  type FunctionDeclaration,
  type LiveSession,
  type Part,
  type Tool,
} from 'firebase/ai';
import { deviceConstraints } from '@web/core/ai/adapters/device';
import {
  checkSignal,
  createFirebaseAI,
  DEFAULT_CLOUD_MODEL,
  generate,
  mapAIError,
  streamFromModel,
  type Source as ObservedAiSource,
} from '@web/core/ai/adapters/hybrid';
import { hasLocalLanguageModelApi } from '@web/core/knowledge/workspace-release';
import type { TransportAdapter } from '@web/core/policy/egress';
import type { Payload } from '@web/core/policy/payload';
import { abortable, type TransportEvent } from '@web/core/policy/stream';
import { publicQuestion } from '@web/core/ai/redaction';
import { calculate } from '@web/core/tools/query-builder';
import type { FirebaseOnlineController } from '@web/firebase/online-controller';
import type { ServiceRegistry } from '@web/firebase/service-registry';
import type { ExtensionFirebaseHost } from './firebase-host';
import { ensureExtensionAppCheck } from './extension-app-check';

export const DEFAULT_EXTENSION_HYBRID_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_EXTENSION_LIVE_MODEL = 'gemini-live-2.5-flash-preview';

export type ExtensionHybridMode =
  | 'auto-hybrid'
  | 'prefer-cloud'
  | 'only-on-device'
  | 'only-in-cloud';

export interface PreparedCloudTransport extends TransportAdapter {
  prepare(signal: AbortSignal): Promise<void>;
  prepared(): boolean;
}

export interface CloudAdapterOptions {
  destination: string;
  backend: string;
  project: string;
  model?: string;
  mode: Payload['config']['mode'];
  maxBytes: number;
  temperature: number;
  maxOutputTokens: number;
  verified: () => boolean;
  fallbackVerified: () => boolean;
  onFailure?: (status: number) => void;
  stepTimeoutMs?: () => number;
  outputConstraint?: keyof typeof deviceConstraints;
}

/**
 * MV3 Seamless Hybrid Cloud/Device Transport Adapter (`firebase/ai`).
 * Unlike a rigid device-gated adapter, `PREFER_ON_DEVICE` and `PREFER_IN_CLOUD` are
 * immediately ready so Firebase AI Logic SDK's `callCloudOrDevice()` automatically
 * executes on Chrome Gemini Nano 4 (`ON_DEVICE`) when available and seamlessly
 * falls back to Gemini Cloud (`IN_CLOUD`) when Nano 4 is not installed.
 */
export function cloudTextAdapter(
  ai: AI,
  registry: ServiceRegistry,
  options: CloudAdapterOptions,
): PreparedCloudTransport {
  const resolvedModel = options.model === undefined ? DEFAULT_CLOUD_MODEL : options.model;
  const config = Object.freeze({ ...options, model: resolvedModel });
  if (
    !config.verified() ||
    registry.signal.aborted ||
    !config.model ||
    (config.mode !== 'ONLY_IN_CLOUD' && !config.fallbackVerified())
  ) {
    throw new Error('POLICY_DENIED');
  }

  const model = getGenerativeModel(ai, {
    mode: InferenceMode[config.mode],
    inCloudParams: {
      model: config.model,
      generationConfig: {
        temperature: config.temperature,
        maxOutputTokens: config.maxOutputTokens,
        ...(config.outputConstraint
          ? {
              responseMimeType:
                config.outputConstraint === 'enum' ? 'text/x.enum' : 'application/json',
              responseSchema: deviceConstraints[config.outputConstraint],
            }
          : {}),
      },
    },
    ...(config.outputConstraint && config.mode !== 'ONLY_IN_CLOUD'
      ? {
          onDeviceParams: {
            promptOptions: {
              responseConstraint: deviceConstraints[config.outputConstraint],
            },
          },
        }
      : {}),
  });

  // Seamless hybrid: PREFER_ON_DEVICE and PREFER_IN_CLOUD do not block when Nano 4 is absent;
  // Firebase AI Logic SDK natively probes LanguageModel.availability() and routes automatically.
  let ready = true;
  let preparing = false;

  const stepTimeout = () => {
    const value = config.stepTimeoutMs?.() ?? 45_000;
    if (!Number.isFinite(value) || value < 1) throw new Error('TIMEOUT');
    return Math.floor(Math.min(45_000, value));
  };

  const failed = (error: unknown): never => mapAIError(error, config.onFailure);
  registry.add('group04-ai-' + config.mode + '-' + config.model, () => {
    ready = false;
  });

  function prompt(payload: Payload, signal: AbortSignal) {
    checkSignal(signal);
    if (
      !ready ||
      registry.signal.aborted ||
      !config.verified() ||
      (config.mode !== 'ONLY_IN_CLOUD' && !config.fallbackVerified()) ||
      payload.purpose !== 'inference' ||
      payload.model !== config.model ||
      payload.backend !== config.backend ||
      payload.project !== config.project ||
      payload.destination !== config.destination ||
      payload.config.mode !== config.mode ||
      payload.config.outputConstraint !== config.outputConstraint ||
      payload.config.grounding !== 'none' ||
      payload.config.temperature !== config.temperature ||
      payload.config.maxOutputTokens !== config.maxOutputTokens ||
      payload.attachments.length ||
      payload.tools.length ||
      payload.toolResults.length ||
      payload.urls.length ||
      !payload.query.trim()
    ) {
      throw new Error('POLICY_DENIED');
    }
    const maxSnippets = 20;
    const parts: string[] = [];
    if (payload.system?.trim()) {
      parts.push(`System: ${payload.system.trim()}`);
    }
    if (payload.snippets.length > 0) {
      const approved = payload.snippets.slice(0, maxSnippets).map(s => s.trim()).filter(Boolean);
      if (approved.length > 0) {
        parts.push(`Context:\n${approved.join('\n---\n')}`);
      }
    }
    if (payload.history.length > 0) {
      const recent = payload.history.slice(-32).map(h => `${h.role}: ${h.text.slice(0, 32_768)}`);
      parts.push(recent.join('\n'));
    }
    parts.push(payload.query);
    return parts.join('\n\n');
  }

  return Object.freeze({
    destination: config.destination,
    backend: config.backend,
    project: config.project,
    model: config.model,
    purposes: ['inference'] as const,
    maxBytes: config.maxBytes,
    mode: config.mode,
    grounding: 'none' as const,
    tools: [],
    media: false,
    prepared: () => ready && !registry.signal.aborted,
    async prepare(signal: AbortSignal) {
      if (preparing || signal.aborted || registry.signal.aborted || !config.verified()) {
        throw new Error('POLICY_DENIED');
      }
      if (!hasLocalLanguageModelApi()) {
        ready = true;
        return;
      }
      preparing = true;
      const combined = AbortSignal.any([signal, registry.signal]);
      try {
        await abortable(model.initializeDeviceModel(() => {}), combined).catch(() => {
          // Non-fatal: Firebase AI Logic SDK will seamlessly fall back to Gemini Cloud.
        });
        checkSignal(combined);
        ready = true;
      } finally {
        preparing = false;
      }
    },
    begin(payload: Payload, signal: AbortSignal) {
      const text = prompt(payload, signal);
      return generate(
        model,
        config.mode,
        text,
        AbortSignal.any([signal, registry.signal]),
        stepTimeout(),
      ).catch(failed);
    },
    beginStream(payload: Payload, signal: AbortSignal): AsyncIterable<TransportEvent> {
      const text = prompt(payload, signal);
      const timeout = stepTimeout();
      if (config.outputConstraint) throw new Error('POLICY_DENIED');
      return streamFromModel(
        model,
        config.mode,
        text,
        signal,
        registry.signal,
        timeout,
        config.onFailure,
      );
    },
  });
}

export function onlineCloudAdapter(
  controller: FirebaseOnlineController,
  options: CloudAdapterOptions,
): PreparedCloudTransport {
  const resolvedModel = options.model === undefined ? DEFAULT_CLOUD_MODEL : options.model;
  const config = Object.freeze({ ...options, model: resolvedModel });
  const sessions = new WeakMap<ServiceRegistry, PreparedCloudTransport>();
  let preparedAdapter: PreparedCloudTransport | undefined;

  const use = <T>(signal: AbortSignal, work: (adapter: PreparedCloudTransport) => T): T => {
    if (!config.verified() || (config.mode !== 'ONLY_IN_CLOUD' && !config.fallbackVerified())) {
      throw new Error('POLICY_DENIED');
    }
    return controller.withApp(signal, (app, registry) => {
      if (app.options.projectId !== config.project) throw new Error('POLICY_DENIED');
      let adapter = sessions.get(registry);
      if (!adapter) {
        adapter = cloudTextAdapter(createFirebaseAI(app), registry, config);
        sessions.set(registry, adapter);
      }
      preparedAdapter = adapter;
      return work(adapter);
    });
  };

  return Object.freeze({
    destination: config.destination,
    backend: config.backend,
    project: config.project,
    model: config.model,
    purposes: ['inference'] as const,
    maxBytes: config.maxBytes,
    mode: config.mode,
    grounding: 'none' as const,
    tools: [],
    media: false,
    prepared: () => true || preparedAdapter?.prepared() === true,
    prepare: (signal: AbortSignal) => use(signal, adapter => adapter.prepare(signal)),
    begin: (payload: Payload, signal: AbortSignal) => use(signal, adapter => adapter.begin(payload, signal)),
    beginStream: (payload: Payload, signal: AbortSignal) =>
      use(signal, adapter => adapter.beginStream!(payload, signal)),
  });
}

// ============================================================================
// Extension Firebase AI Logic SDK Complete Hybrid Engine (`firebase/ai`)
// ============================================================================

export interface StructuredTakeawaysResult {
  readonly summary: string;
  readonly keyPoints: readonly string[];
  readonly actionItems: readonly string[];
  readonly sentiment: 'positive' | 'neutral' | 'critical';
  readonly observedSource: ObservedAiSource;
  readonly elapsedMs: number;
}

export interface HybridGenerationRequest {
  readonly prompt: string;
  readonly mode?: ExtensionHybridMode | undefined;
  readonly model?: string | undefined;
  readonly enableSearchGrounding?: boolean | undefined;
  readonly urlContextUrls?: readonly string[] | undefined;
  readonly enableLocalTools?: boolean | undefined;
  readonly mediaFiles?: readonly File[] | undefined;
  readonly onChunk?: ((delta: string) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface HybridGenerationOutcome {
  readonly text: string;
  readonly observedSource: ObservedAiSource;
  readonly sdkMode: 'PREFER_ON_DEVICE' | 'PREFER_IN_CLOUD' | 'ONLY_ON_DEVICE' | 'ONLY_IN_CLOUD';
  readonly model: string;
  readonly elapsedMs: number;
  readonly groundedSources: readonly { readonly title: string; readonly url: string }[];
  readonly toolCallsExecuted: readonly string[];
}

export interface LocalWorkspaceSearchProvider {
  searchNotes(query: string): Promise<readonly { title: string; excerpt: string }[]>;
}

export interface ExtensionHybridAiEngineOptions {
  readonly firebaseHost: ExtensionFirebaseHost;
  readonly defaultModel?: string | undefined;
  readonly liveModel?: string | undefined;
  readonly workspaceTools?: LocalWorkspaceSearchProvider | undefined;
  readonly aiFactory?: ((host: ExtensionFirebaseHost) => Promise<AI>) | undefined;
}

export interface ExtensionHybridAiEngine {
  isDeviceOnly(): boolean;
  hasNanoPromptApi(): boolean;
  generateHybrid(request: HybridGenerationRequest): Promise<HybridGenerationOutcome>;
  extractStructuredTakeaways(
    text: string,
    options?: { readonly mode?: ExtensionHybridMode; readonly model?: string; readonly signal?: AbortSignal },
  ): Promise<StructuredTakeawaysResult>;
  countPromptTokens(prompt: string, modelName?: string): Promise<{ totalTokens: number }>;
  runServerTemplate(
    templateId: string,
    inputs: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<string>;
  openLiveSession(options?: {
    readonly model?: string;
    readonly signal?: AbortSignal;
  }): Promise<LiveSession>;
}

const TAKEAWAYS_SCHEMA = Schema.object({
  properties: {
    summary: Schema.string(),
    keyPoints: Schema.array({ items: Schema.string() }),
    actionItems: Schema.array({ items: Schema.string() }),
    sentiment: Schema.enumString({ enum: ['positive', 'neutral', 'critical'] }),
  },
});

const LOCAL_TOOL_DECLARATIONS: readonly FunctionDeclaration[] = [
  {
    name: 'calculate_decimal',
    description: 'Evaluates exact fixed-scale decimal arithmetic (+, -, *, /) locally on device.',
    parameters: Schema.object({
      properties: {
        left: Schema.number(),
        right: Schema.number(),
        operator: Schema.enumString({ enum: ['add', 'subtract', 'multiply', 'divide'] }),
      },
    }),
  },
  {
    name: 'search_local_workspace',
    description: 'Searches local notes and clipped pages saved on this device.',
    parameters: Schema.object({
      properties: {
        query: Schema.string(),
      },
    }),
  },
];

function mapExtensionModeToSdkKey(
  mode: ExtensionHybridMode,
  deviceOnly: boolean,
): 'PREFER_ON_DEVICE' | 'PREFER_IN_CLOUD' | 'ONLY_ON_DEVICE' | 'ONLY_IN_CLOUD' {
  if (deviceOnly) {
    if (mode === 'only-in-cloud' || mode === 'prefer-cloud') {
      throw new Error('POLICY_DENIED');
    }
    return 'ONLY_ON_DEVICE';
  }
  switch (mode) {
    case 'auto-hybrid':
      return 'PREFER_ON_DEVICE';
    case 'prefer-cloud':
      return 'PREFER_IN_CLOUD';
    case 'only-on-device':
      return 'ONLY_ON_DEVICE';
    case 'only-in-cloud':
      return 'ONLY_IN_CLOUD';
  }
}

function mapInferenceSource(raw: unknown, fallback: ObservedAiSource): ObservedAiSource {
  if (raw === InferenceSource.ON_DEVICE || raw === 'on_device') return 'ON_DEVICE';
  if (raw === InferenceSource.IN_CLOUD || raw === 'in_cloud') return 'IN_CLOUD';
  return fallback;
}

async function fileToInlineDataPart(file: File): Promise<Part> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return {
    type: 'inlineData',
    inlineData: {
      mimeType: file.type || 'application/octet-stream',
      data: btoa(binary),
    },
  };
}

function buildOfflineExtractiveFallback(prompt: string): string {
  const mathMatch = /(-?\d+(?:\.\d+)?)\s*([+\-*/])\s*(-?\d+(?:\.\d+)?)/.exec(prompt);
  if (mathMatch) {
    const left = Number(mathMatch[1]);
    const opRaw = mathMatch[2]!;
    const right = Number(mathMatch[3]);
    const operator =
      opRaw === '+' ? 'add' : opRaw === '-' ? 'subtract' : opRaw === '/' ? 'divide' : 'multiply';
    try {
      const calc = calculate({ left, right, operator });
      return `Computed locally on device: **${left} ${opRaw} ${right} = ${calc.decimal}**.`;
    } catch {
      // Fall through to local summary.
    }
  }
  const sentences = prompt
    .split(/(?<=[.!?])\s+|\r?\n+/)
    .map(s => s.trim())
    .filter(s => s.length > 0);
  if (sentences.length > 1) {
    return `Local Device-Only summary (${sentences.length} segments):\n- ${sentences.slice(0, 4).join('\n- ')}`;
  }
  return `Device Only is active (0 external network calls). Switch the extension bar to **Hybrid Ready** to enable Firebase AI Logic SDK automatic hybrid routing (\`PREFER_ON_DEVICE\` -> Gemini Cloud fallback), or enable Chrome built-in Gemini Nano 4.`;
}

function redactForCloudIfNeeded(prompt: string): string {
  if (publicQuestion(prompt, [])) {
    return prompt;
  }
  return prompt
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[redacted-email]')
    .replace(/(?:bearer\s+|(?:api[_ -]?key|password|token|secret)\s*[:=]\s*)\S+/gi, '[redacted-secret]')
    .replace(/\b(?:\d[ -]*?){13,19}\b/g, '[redacted-card]');
}

/**
 * Full-featured Firebase AI Logic SDK (`firebase/ai`) hybrid engine for VaultLens MV3 surfaces:
 * - Auto Hybrid (`InferenceMode.PREFER_ON_DEVICE`): Nano 4 on-device first -> seamless Gemini Cloud fallback
 * - Prefer Cloud (`InferenceMode.PREFER_IN_CLOUD`): Gemini Cloud first -> seamless Nano 4 fallback
 * - On-Device Only (`InferenceMode.ONLY_ON_DEVICE`) & Cloud Only (`InferenceMode.ONLY_IN_CLOUD`)
 * - Structured JSON Output (`Schema.object`), Function Calling (`FunctionCallingMode.AUTO`),
 *   Google Search & URL Context Grounding, Multimodal `inlineData`, `countTokens`,
 *   `getTemplateGenerativeModel`, and `getLiveGenerativeModel`.
 */
export function createExtensionHybridAiEngine(
  options: ExtensionHybridAiEngineOptions,
): ExtensionHybridAiEngine {
  const defaultModel = options.defaultModel ?? DEFAULT_EXTENSION_HYBRID_MODEL;
  const defaultLiveModel = options.liveModel ?? DEFAULT_EXTENSION_LIVE_MODEL;

  async function acquireAI(): Promise<AI> {
    if (options.aiFactory) {
      return options.aiFactory(options.firebaseHost);
    }
    const app = await options.firebaseHost.acquireOnlineApp();
    await ensureExtensionAppCheck(app).catch(() => null);
    return createFirebaseAI(app);
  }

  return {
    isDeviceOnly: () => options.firebaseHost.isDeviceOnly(),
    hasNanoPromptApi: () => hasLocalLanguageModelApi(),

    async generateHybrid(request: HybridGenerationRequest): Promise<HybridGenerationOutcome> {
      const trimmed = request.prompt.trim();
      if (!trimmed) {
        throw new Error('INVALID_INPUT');
      }
      if (request.signal?.aborted) {
        throw new Error('CANCELLED');
      }

      const deviceOnly = options.firebaseHost.isDeviceOnly();
      const requestedMode = request.mode ?? 'auto-hybrid';

      if (
        deviceOnly &&
        (request.enableSearchGrounding ||
          (request.urlContextUrls && request.urlContextUrls.length > 0) ||
          (request.mediaFiles && request.mediaFiles.length > 0))
      ) {
        throw new Error('POLICY_DENIED');
      }

      const sdkModeKey = mapExtensionModeToSdkKey(requestedMode, deviceOnly);
      const modelName = request.model ?? defaultModel;
      const started = performance.now();

      // Strict 0-egress local execution when Device Only is active
      if (deviceOnly) {
        const globalLm = (
          globalThis as {
            LanguageModel?: {
              availability?: () => Promise<string>;
              create?: () => Promise<{ prompt(input: string): Promise<string>; destroy?(): void }>;
            };
          }
        ).LanguageModel;
        if (globalLm && typeof globalLm.create === 'function') {
          try {
            const avail =
              typeof globalLm.availability === 'function'
                ? await globalLm.availability()
                : 'available';
            if (avail !== 'unavailable') {
              const session = await globalLm.create();
              try {
                const nanoText = await session.prompt(trimmed);
                request.onChunk?.(nanoText);
                return {
                  text: nanoText,
                  observedSource: 'ON_DEVICE',
                  sdkMode: 'ONLY_ON_DEVICE',
                  model: 'gemini-nano-4',
                  elapsedMs: Math.max(1, Math.round(performance.now() - started)),
                  groundedSources: [],
                  toolCallsExecuted: [],
                };
              } finally {
                session.destroy?.();
              }
            }
          } catch {
            // Fall back to deterministic local extractive synthesis.
          }
        }
        const fallbackText = buildOfflineExtractiveFallback(trimmed);
        request.onChunk?.(fallbackText);
        return {
          text: fallbackText,
          observedSource: 'ON_DEVICE',
          sdkMode: 'ONLY_ON_DEVICE',
          model: 'local-extractive',
          elapsedMs: Math.max(1, Math.round(performance.now() - started)),
          groundedSources: [],
          toolCallsExecuted: [],
        };
      }

      // Hybrid Ready: use Firebase AI Logic SDK (`firebase/ai`) natively!
      const ai = await acquireAI();
      const hasCloudOnlyFeatures =
        Boolean(request.enableSearchGrounding) ||
        Boolean(request.urlContextUrls && request.urlContextUrls.length > 0) ||
        Boolean(request.enableLocalTools) ||
        Boolean(request.mediaFiles && request.mediaFiles.length > 0);

      const effectiveSdkMode: typeof sdkModeKey = hasCloudOnlyFeatures
        ? 'ONLY_IN_CLOUD'
        : sdkModeKey;

      const tools: Tool[] = [];
      if (request.enableSearchGrounding) {
        tools.push({ googleSearch: {} });
      }
      if (request.urlContextUrls && request.urlContextUrls.length > 0) {
        tools.push({ urlContext: {} });
      }
      if (request.enableLocalTools && !request.enableSearchGrounding) {
        tools.push({ functionDeclarations: [...LOCAL_TOOL_DECLARATIONS] });
      }

      const safePrompt =
        effectiveSdkMode === 'ONLY_ON_DEVICE' ? trimmed : redactForCloudIfNeeded(trimmed);

      const model = getGenerativeModel(ai, {
        mode: InferenceMode[effectiveSdkMode],
        inCloudParams: {
          model: modelName,
          ...(tools.length > 0 ? { tools } : {}),
          ...(request.enableLocalTools && !request.enableSearchGrounding
            ? {
                toolConfig: {
                  functionCallingConfig: { mode: FunctionCallingMode.AUTO },
                },
              }
            : {}),
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 1024,
          },
        },
      });

      const parts: Part[] = [{ type: 'text', text: safePrompt }];
      if (request.mediaFiles && request.mediaFiles.length > 0) {
        for (const file of request.mediaFiles.slice(0, 4)) {
          parts.push(await fileToInlineDataPart(file));
        }
      }

      const toolCallsExecuted: string[] = [];

      if (request.onChunk && !request.enableLocalTools && parts.length === 1) {
        const streamRes = await model.generateContentStream(
          safePrompt,
          request.signal ? { signal: request.signal } : undefined,
        );
        for await (const chunk of streamRes.stream) {
          if (request.signal?.aborted) throw new Error('CANCELLED');
          const piece = chunk.text();
          if (piece) request.onChunk(piece);
        }
        const finalResp = await streamRes.response;
        const observed = mapInferenceSource(
          finalResp.inferenceSource,
          effectiveSdkMode === 'ONLY_ON_DEVICE' ? 'ON_DEVICE' : 'IN_CLOUD',
        );
        const chunks = finalResp.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const groundedSources = chunks
          .map(c => ({
            title: c.web?.title ?? c.web?.uri ?? 'Web source',
            url: c.web?.uri ?? '',
          }))
          .filter(c => c.url.startsWith('https://'));

        return {
          text: finalResp.text(),
          observedSource: observed,
          sdkMode: effectiveSdkMode,
          model: modelName,
          elapsedMs: Math.max(1, Math.round(performance.now() - started)),
          groundedSources,
          toolCallsExecuted,
        };
      }

      const initialResult = await model.generateContent(
        parts.length === 1 ? safePrompt : parts,
        request.signal ? { signal: request.signal } : undefined,
      );
      let finalResponse = initialResult.response;
      const calls = finalResponse.functionCalls?.() ?? [];

      if (calls.length > 0 && request.enableLocalTools) {
        const call = calls[0]!;
        toolCallsExecuted.push(call.name);
        let toolOutput: Record<string, unknown> = { status: 'unsupported' };

        if (call.name === 'calculate_decimal') {
          const args = (call.args ?? {}) as {
            left?: unknown;
            right?: unknown;
            operator?: unknown;
          };
          const op =
            args.operator === 'add' ||
            args.operator === 'subtract' ||
            args.operator === 'multiply' ||
            args.operator === 'divide'
              ? args.operator
              : 'add';
          const calc = calculate({
            left: Number(args.left ?? 0),
            right: Number(args.right ?? 0),
            operator: op,
          });
          toolOutput = { decimal: calc.decimal, rounded: calc.rounded };
        } else if (call.name === 'search_local_workspace') {
          const args = (call.args ?? {}) as { query?: unknown };
          const q = typeof args.query === 'string' ? args.query : safePrompt;
          const notes = options.workspaceTools
            ? await options.workspaceTools.searchNotes(q)
            : [];
          toolOutput = { count: notes.length, matches: notes.slice(0, 5) };
        }

        const followUp = await model.generateContent(
          {
            contents: [
              { role: 'user', parts: [{ type: 'text', text: safePrompt }] },
              { role: 'model', parts: [{ type: 'functionCall', functionCall: call }] },
              {
                role: 'function',
                parts: [
                  {
                    type: 'functionResponse',
                    functionResponse: { name: call.name, response: toolOutput },
                  },
                ],
              },
            ],
          },
          request.signal ? { signal: request.signal } : undefined,
        );
        finalResponse = followUp.response;
      }

      const text = finalResponse.text();
      request.onChunk?.(text);
      const observed = mapInferenceSource(
        finalResponse.inferenceSource,
        effectiveSdkMode === 'ONLY_ON_DEVICE' ? 'ON_DEVICE' : 'IN_CLOUD',
      );
      const chunks = finalResponse.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      const groundedSources = chunks
        .map(c => ({
          title: c.web?.title ?? c.web?.uri ?? 'Web source',
          url: c.web?.uri ?? '',
        }))
        .filter(c => c.url.startsWith('https://'));

      return {
        text,
        observedSource: observed,
        sdkMode: effectiveSdkMode,
        model: modelName,
        elapsedMs: Math.max(1, Math.round(performance.now() - started)),
        groundedSources,
        toolCallsExecuted,
      };
    },

    async extractStructuredTakeaways(
      text: string,
      opts?: {
        readonly mode?: ExtensionHybridMode;
        readonly model?: string;
        readonly signal?: AbortSignal;
      },
    ): Promise<StructuredTakeawaysResult> {
      const trimmed = text.trim();
      if (!trimmed) throw new Error('INVALID_INPUT');
      const started = performance.now();
      const deviceOnly = options.firebaseHost.isDeviceOnly();

      if (deviceOnly) {
        const lines = trimmed
          .split(/\r?\n+/)
          .map(l => l.trim())
          .filter(Boolean);
        return {
          summary: lines[0]?.slice(0, 240) ?? trimmed.slice(0, 240),
          keyPoints: lines.slice(0, 3).map(l => l.slice(0, 160)),
          actionItems: [],
          sentiment: 'neutral',
          observedSource: 'ON_DEVICE',
          elapsedMs: Math.max(1, Math.round(performance.now() - started)),
        };
      }

      const sdkModeKey = mapExtensionModeToSdkKey(opts?.mode ?? 'auto-hybrid', false);
      const ai = await acquireAI();
      const model = getGenerativeModel(ai, {
        mode: InferenceMode[sdkModeKey],
        inCloudParams: {
          model: opts?.model ?? defaultModel,
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 1024,
            responseMimeType: 'application/json',
            responseSchema: TAKEAWAYS_SCHEMA,
          },
        },
        ...(sdkModeKey !== 'ONLY_IN_CLOUD'
          ? {
              onDeviceParams: {
                promptOptions: {
                  responseConstraint: TAKEAWAYS_SCHEMA,
                },
              },
            }
          : {}),
      });

      const safeInput =
        sdkModeKey === 'ONLY_ON_DEVICE' ? trimmed : redactForCloudIfNeeded(trimmed);
      const { response } = await model.generateContent(
        `Extract structured JSON takeaways, action items, and sentiment from:\n\n${safeInput}`,
        opts?.signal ? { signal: opts.signal } : undefined,
      );
      const parsed = JSON.parse(response.text()) as {
        summary?: unknown;
        keyPoints?: unknown;
        actionItems?: unknown;
        sentiment?: unknown;
      };
      const sentiment =
        parsed.sentiment === 'positive' ||
        parsed.sentiment === 'neutral' ||
        parsed.sentiment === 'critical'
          ? parsed.sentiment
          : 'neutral';

      return {
        summary: typeof parsed.summary === 'string' ? parsed.summary : '',
        keyPoints: Array.isArray(parsed.keyPoints)
          ? parsed.keyPoints.filter((item): item is string => typeof item === 'string')
          : [],
        actionItems: Array.isArray(parsed.actionItems)
          ? parsed.actionItems.filter((item): item is string => typeof item === 'string')
          : [],
        sentiment,
        observedSource: mapInferenceSource(response.inferenceSource, 'IN_CLOUD'),
        elapsedMs: Math.max(1, Math.round(performance.now() - started)),
      };
    },

    async countPromptTokens(prompt: string, modelName?: string): Promise<{ totalTokens: number }> {
      if (options.firebaseHost.isDeviceOnly()) {
        throw new Error('POLICY_DENIED');
      }
      const ai = await acquireAI();
      const model = getGenerativeModel(ai, {
        mode: InferenceMode.ONLY_IN_CLOUD,
        inCloudParams: { model: modelName ?? defaultModel },
      });
      const result = await model.countTokens(redactForCloudIfNeeded(prompt));
      return { totalTokens: result.totalTokens };
    },

    async runServerTemplate(
      templateId: string,
      inputs: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<string> {
      if (options.firebaseHost.isDeviceOnly() || signal?.aborted) {
        throw new Error('POLICY_DENIED');
      }
      const ai = await acquireAI();
      const templateModel = getTemplateGenerativeModel(ai);
      const { response } = await templateModel.generateContent(
        { templateId, templateVariables: inputs },
        signal ? { signal } : undefined,
      );
      return response.text();
    },

    async openLiveSession(opts?: {
      readonly model?: string;
      readonly signal?: AbortSignal;
    }): Promise<LiveSession> {
      if (options.firebaseHost.isDeviceOnly() || opts?.signal?.aborted) {
        throw new Error('POLICY_DENIED');
      }
      const ai = await acquireAI();
      const liveModel = getLiveGenerativeModel(ai, {
        model: opts?.model ?? defaultLiveModel,
        generationConfig: {
          responseModalities: [ResponseModality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
        },
      });
      return liveModel.connect();
    },
  };
}
