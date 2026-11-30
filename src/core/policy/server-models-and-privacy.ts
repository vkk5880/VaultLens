import type { Policy } from '../contracts/domain';

export const SERVER_CLOUD_MODELS_STORAGE_KEY = 'vaultlens:server-cloud-models:v1';
export const SERVER_CLOUD_MODELS_EVENT = 'vaultlens:server-cloud-models-changed';
export const GOOGLE_AUTH_SESSION_STORAGE_KEY = 'vaultlens:google-auth-session:v1';

/**
 * Baseline server configuration matching Firebase Remote Config defaults
 * (`cloud_default_model` = `gemini-4-hydrogen` + 4 server options).
 * Used ONLY before the first Remote Config fetch settles or when offline;
 * live values fetched from Remote Config always supersede this baseline.
 */
export const BASELINE_SERVER_DEFAULT_MODEL = 'gemini-4-hydrogen';
export const BASELINE_SERVER_CLOUD_MODELS: readonly string[] = Object.freeze([
  'gemini-4-hydrogen',
  'gemini-4-carbon',
  'gemini-4-neon',
  'gemini-3.8-flash',
]);

export interface ServerCloudModelsState {
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly source: 'server' | 'baseline';
  readonly fetchedAt: number | null;
}

export interface PersistedGoogleAuthSession {
  readonly uid: string;
  readonly email: string | null;
  readonly displayName: string | null;
  readonly photoURL?: string | null | undefined;
  readonly updatedAt: number;
}

export interface OfflineDownloadProgress {
  readonly staged: number;
  readonly total: number;
  readonly bytes: number;
  readonly totalBytes: number;
  readonly ratio: number;
}

/**
 * Axis 1: Cloud Sync preference — whether records sync encrypted to Cloud or remain strictly local.
 * Even when global Cloud Sync is opted in, any individual note/chat can be set to `LOCAL_ONLY`.
 */
export type CloudSyncMode = 'LOCAL_ONLY' | 'ENCRYPTED_CLOUD';

/**
 * Axis 2: AI Model Access privacy mode for a note/chat:
 * - `NANO_ONLY`: Gemini Nano 4 / On-device AI can always access; NEVER sent automatically to Cloud AI models.
 * - `ANY_MODEL`: Accessible to both Gemini Nano 4 (on-device) AND Firebase AI Logic Cloud models.
 */
export type AiAccessMode = 'NANO_ONLY' | 'ANY_MODEL';

const MODEL_ID_PATTERN = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i;

export function isValidServerModelId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length >= 3 &&
    value.trim().length <= 100 &&
    MODEL_ID_PATTERN.test(value.trim())
  );
}

export function normalizeServerModelsList(
  rawModels: readonly string[] | undefined,
  defaultModel?: string | undefined,
): readonly string[] {
  const unique: string[] = [];
  const pushValid = (candidate: string | undefined) => {
    if (!candidate) return;
    const trimmed = candidate.trim();
    if (!isValidServerModelId(trimmed)) return;
    if (!unique.includes(trimmed)) {
      unique.push(trimmed);
    }
  };
  pushValid(defaultModel);
  if (rawModels) {
    for (const item of rawModels) {
      pushValid(item);
    }
  }
  if (unique.length === 0) {
    return BASELINE_SERVER_CLOUD_MODELS;
  }
  return Object.freeze(unique.slice(0, 16));
}

/**
 * Formats any server-configured Firebase AI Logic model ID into a human-friendly label
 * without hardcoding a fixed closed list of options.
 */
export function formatServerModelName(modelId: string): string {
  const trimmed = modelId.trim();
  if (!trimmed) return 'Server Default';
  const stripped = trimmed.replace(/^models\//i, '');
  const tokens = stripped.split(/[-_]+/).filter(Boolean);
  return tokens
    .map(tok => {
      const lower = tok.toLowerCase();
      if (lower === 'gemini') return 'Gemini';
      if (lower === 'ai') return 'AI';
      if (/^\d+(?:\.\d+)*$/.test(tok)) return tok;
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(' ');
}

export function formatCloudModelOptionLabel(
  modelId: string,
  serverDefaultModel: string,
): string {
  const trimmed = modelId.trim();
  const baseName = formatServerModelName(trimmed);
  if (trimmed && trimmed === serverDefaultModel.trim()) {
    return `${baseName} (Default)`;
  }
  return baseName;
}

const serverModelListeners = new Set<() => void>();
let cachedRawServerModels: string | null | undefined;
let cachedParsedServerModels: ServerCloudModelsState = Object.freeze({
  defaultModel: BASELINE_SERVER_DEFAULT_MODEL,
  models: BASELINE_SERVER_CLOUD_MODELS,
  source: 'baseline',
  fetchedAt: null,
});

function parseServerModelsJson(raw: string | null): ServerCloudModelsState {
  if (!raw) {
    return Object.freeze({
      defaultModel: BASELINE_SERVER_DEFAULT_MODEL,
      models: BASELINE_SERVER_CLOUD_MODELS,
      source: 'baseline',
      fetchedAt: null,
    });
  }
  try {
    const parsed = JSON.parse(raw) as {
      defaultModel?: unknown;
      models?: unknown;
      fetchedAt?: unknown;
      source?: unknown;
    };
    const rawList = Array.isArray(parsed?.models)
      ? parsed.models.filter((item): item is string => typeof item === 'string')
      : undefined;
    const rawDefault = isValidServerModelId(parsed?.defaultModel)
      ? parsed.defaultModel.trim()
      : rawList?.[0]?.trim() || BASELINE_SERVER_DEFAULT_MODEL;
    const models = normalizeServerModelsList(rawList, rawDefault);
    const defaultModel = models.includes(rawDefault)
      ? rawDefault
      : (models[0] ?? BASELINE_SERVER_DEFAULT_MODEL);
    return Object.freeze({
      defaultModel,
      models,
      source: parsed?.source === 'server' ? 'server' : 'baseline',
      fetchedAt:
        typeof parsed?.fetchedAt === 'number' && Number.isFinite(parsed.fetchedAt)
          ? parsed.fetchedAt
          : null,
    });
  } catch {
    return Object.freeze({
      defaultModel: BASELINE_SERVER_DEFAULT_MODEL,
      models: BASELINE_SERVER_CLOUD_MODELS,
      source: 'baseline',
      fetchedAt: null,
    });
  }
}

export function readServerCloudModels(): ServerCloudModelsState {
  try {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    const raw = storage ? storage.getItem(SERVER_CLOUD_MODELS_STORAGE_KEY) : null;
    if (raw === cachedRawServerModels) {
      return cachedParsedServerModels;
    }
    const next = parseServerModelsJson(raw);
    cachedRawServerModels = raw;
    cachedParsedServerModels = next;
    return next;
  } catch {
    return cachedParsedServerModels;
  }
}

export function writeServerCloudModels(input: {
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly fetchedAt?: number | null | undefined;
  readonly source?: 'server' | 'baseline' | undefined;
}): ServerCloudModelsState {
  const normalizedModels = normalizeServerModelsList(input.models, input.defaultModel);
  const resolvedDefault =
    isValidServerModelId(input.defaultModel) && normalizedModels.includes(input.defaultModel.trim())
      ? input.defaultModel.trim()
      : (normalizedModels[0] ?? BASELINE_SERVER_DEFAULT_MODEL);
  const next: ServerCloudModelsState = Object.freeze({
    defaultModel: resolvedDefault,
    models: normalizedModels,
    source: input.source ?? 'server',
    fetchedAt: input.fetchedAt ?? Date.now(),
  });
  const serialized = JSON.stringify(next);
  cachedRawServerModels = serialized;
  cachedParsedServerModels = next;
  try {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    storage?.setItem(SERVER_CLOUD_MODELS_STORAGE_KEY, serialized);
  } catch {
    cachedRawServerModels = undefined;
  }
  for (const listener of serverModelListeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber errors
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(SERVER_CLOUD_MODELS_EVENT));
    } catch {
      // Ignore event dispatch errors in restricted environments
    }
  }
  return next;
}

export function subscribeServerCloudModels(listener: () => void): () => void {
  serverModelListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SERVER_CLOUD_MODELS_STORAGE_KEY) {
      cachedRawServerModels = undefined;
      listener();
    }
  };
  const onCustom = () => {
    cachedRawServerModels = undefined;
    listener();
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onStorage);
    window.addEventListener(SERVER_CLOUD_MODELS_EVENT, onCustom);
  }
  return () => {
    serverModelListeners.delete(listener);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(SERVER_CLOUD_MODELS_EVENT, onCustom);
    }
  };
}

/**
 * Converts the 2 independent user choices (`aiAccess` + `syncMode`) into canonical `Policy` fields:
 * - `NANO_ONLY` + `LOCAL_ONLY`      -> `{ egress: 'NEVER', sync: 'NEVER' }`
 * - `NANO_ONLY` + `ENCRYPTED_CLOUD` -> `{ egress: 'CIPHERTEXT_ONLY', sync: 'CIPHERTEXT_OPT_IN' }`
 * - `ANY_MODEL` + `LOCAL_ONLY`      -> `{ egress: 'APPROVED_CLOUD', sync: 'NEVER' }`
 * - `ANY_MODEL` + `ENCRYPTED_CLOUD` -> `{ egress: 'APPROVED_CLOUD', sync: 'CIPHERTEXT_OPT_IN' }`
 */
export function policyFromTwoAxis(
  aiAccess: AiAccessMode,
  syncMode: CloudSyncMode,
): { readonly egress: Policy['egress']; readonly sync: Policy['sync'] } {
  const sync: Policy['sync'] = syncMode === 'ENCRYPTED_CLOUD' ? 'CIPHERTEXT_OPT_IN' : 'NEVER';
  if (aiAccess === 'ANY_MODEL') {
    return { egress: 'APPROVED_CLOUD', sync };
  }
  return {
    egress: sync === 'CIPHERTEXT_OPT_IN' ? 'CIPHERTEXT_ONLY' : 'NEVER',
    sync,
  };
}

export function twoAxisFromPolicy(input: {
  readonly egress: Policy['egress'];
  readonly sync: Policy['sync'];
}): { readonly aiAccess: AiAccessMode; readonly syncMode: CloudSyncMode } {
  return {
    aiAccess: input.egress === 'APPROVED_CLOUD' ? 'ANY_MODEL' : 'NANO_ONLY',
    syncMode: input.sync === 'CIPHERTEXT_OPT_IN' ? 'ENCRYPTED_CLOUD' : 'LOCAL_ONLY',
  };
}
