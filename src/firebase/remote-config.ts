import type { FirebaseApp } from 'firebase/app';
import type { PublicFirebaseConfig } from './config';
import type { ServiceRegistry } from './service-registry';
import { CONFIG_MAX_AGE, DEFAULT_CONFIG, parseConfig } from '../core/policy/config-snapshot';
import type { ConfigSnapshot, RoutingConfig } from '../core/policy/config-snapshot';
import {
  BASELINE_SERVER_CLOUD_MODELS,
  BASELINE_SERVER_DEFAULT_MODEL,
  isValidServerModelId,
  normalizeServerModelsList,
  writeServerCloudModels,
} from '../core/policy/server-models-and-privacy';

export const CONFIG_FETCH_INTERVAL = 60 * 1000;
export const CONFIG_FETCH_TIMEOUT = 10000;

type RemoteConfigSdk = typeof import('firebase/remote-config');
type RemoteConfigInstance = ReturnType<RemoteConfigSdk['getRemoteConfig']>;

const DEFAULT_MODES = new Set<RoutingConfig['default_mode']>([
  'auto',
  'prefer-device',
  'sanitize-cloud',
  'prefer-cloud',
  'cloud-only',
]);

const REMOTE_PARAM_KEYS = [
  'vaultlens_config',
  'cloud_default_model',
  'cloud_model',
  'cloud_models',
  'cloud_advanced_model',
  'cloud_balanced_model',
  'cloud_lightweight_model',
  'cloud_enabled',
  'google_search_enabled',
  'url_context_enabled',
  'live_voice_enabled',
  'sync_enabled',
] as const;

function readRemoteString(sdk: RemoteConfigSdk, rc: RemoteConfigInstance, key: string): string | undefined {
  const val = sdk.getValue(rc, key);
  if (val.getSource() !== 'remote') return undefined;
  const trimmed = val.asString().trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readRemoteBoolean(sdk: RemoteConfigSdk, rc: RemoteConfigInstance, key: string): boolean | undefined {
  const val = sdk.getValue(rc, key);
  if (val.getSource() !== 'remote') return undefined;
  const raw = val.asString().trim().toLowerCase();
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  return undefined;
}

function parseModelsListString(raw: string | undefined): string[] {
  if (!raw) return [];
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) {
        return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      }
    } catch {
      // Fall back to comma-separated parsing below.
    }
  }
  return trimmed
    .split(',')
    .map(part => part.trim())
    .filter(Boolean);
}

interface ParsedVaultlensConfig {
  readonly version?: number;
  readonly config: Partial<RoutingConfig>;
}

function parseVaultlensConfigParam(raw: string | undefined): ParsedVaultlensConfig {
  if (!raw) return { config: {} };
  try {
    const parsed = JSON.parse(raw) as {
      version?: unknown;
      config?: Record<string, unknown>;
    };
    const obj = parsed?.config && typeof parsed.config === 'object' ? parsed.config : {};
    const config: Record<string, unknown> = {};
    if (typeof obj.cloud_enabled === 'boolean') config.cloud_enabled = obj.cloud_enabled;
    if (typeof obj.default_mode === 'string' && DEFAULT_MODES.has(obj.default_mode as RoutingConfig['default_mode'])) {
      config.default_mode = obj.default_mode;
    }
    if (isValidServerModelId(obj.cloud_model)) config.cloud_model = obj.cloud_model.trim();
    if (Array.isArray(obj.cloud_models)) {
      const validList = obj.cloud_models
        .filter((m): m is string => isValidServerModelId(m))
        .map(m => m.trim())
        .slice(0, 16);
      if (validList.length > 0) config.cloud_models = validList;
    }
    if (typeof obj.confidence_threshold === 'number' && Number.isInteger(obj.confidence_threshold)) {
      config.confidence_threshold = obj.confidence_threshold;
    }
    if (typeof obj.long_prompt_chars === 'number' && Number.isInteger(obj.long_prompt_chars)) {
      config.long_prompt_chars = obj.long_prompt_chars;
    }
    if (typeof obj.max_file_bytes === 'number' && Number.isInteger(obj.max_file_bytes)) {
      config.max_file_bytes = obj.max_file_bytes;
    }
    if (typeof obj.max_agent_steps === 'number' && Number.isInteger(obj.max_agent_steps)) {
      config.max_agent_steps = obj.max_agent_steps;
    }
    if (typeof obj.search_enabled === 'boolean') config.search_enabled = obj.search_enabled;
    if (typeof obj.url_context_enabled === 'boolean') config.url_context_enabled = obj.url_context_enabled;
    if (typeof obj.live_enabled === 'boolean') config.live_enabled = obj.live_enabled;
    if (typeof obj.sync_enabled === 'boolean') config.sync_enabled = obj.sync_enabled;
    if (typeof obj.emergency_local_only === 'boolean') config.emergency_local_only = obj.emergency_local_only;
    if (typeof obj.max_cloud_retries === 'number' && Number.isInteger(obj.max_cloud_retries)) {
      config.max_cloud_retries = obj.max_cloud_retries;
    }
    return {
      ...(typeof parsed?.version === 'number' && Number.isSafeInteger(parsed.version) && parsed.version > 0
        ? { version: parsed.version }
        : {}),
      config: config as Partial<RoutingConfig>,
    };
  } catch {
    return { config: {} };
  }
}

interface ResolvedRemoteParameters {
  readonly hasRemote: boolean;
  readonly version?: number;
  readonly defaultModel: string;
  readonly models: readonly string[];
  readonly routingConfig: RoutingConfig;
}

function resolveRemoteParameters(
  sdk: RemoteConfigSdk,
  rc: RemoteConfigInstance,
  fallbackModel?: string,
): ResolvedRemoteParameters {
  const hasRemote = REMOTE_PARAM_KEYS.some(key => sdk.getValue(rc, key).getSource() === 'remote');
  const parsedVaultlens = parseVaultlensConfigParam(readRemoteString(sdk, rc, 'vaultlens_config'));

  const cloudDefaultModel = readRemoteString(sdk, rc, 'cloud_default_model');
  const cloudModel = readRemoteString(sdk, rc, 'cloud_model');
  const cloudAdvancedModel = readRemoteString(sdk, rc, 'cloud_advanced_model');
  const cloudBalancedModel = readRemoteString(sdk, rc, 'cloud_balanced_model');
  const cloudLightweightModel = readRemoteString(sdk, rc, 'cloud_lightweight_model');

  const rawDefaultCandidate =
    cloudDefaultModel ??
    cloudModel ??
    parsedVaultlens.config.cloud_model ??
    fallbackModel ??
    BASELINE_SERVER_DEFAULT_MODEL;
  const defaultModel = isValidServerModelId(rawDefaultCandidate)
    ? rawDefaultCandidate.trim()
    : BASELINE_SERVER_DEFAULT_MODEL;

  const explicitCloudModels = parseModelsListString(readRemoteString(sdk, rc, 'cloud_models'));
  const assembledIndividualModels = [
    cloudDefaultModel ?? cloudModel,
    cloudAdvancedModel,
    cloudBalancedModel,
    cloudLightweightModel,
  ].filter((item): item is string => Boolean(item));

  const candidateModels =
    explicitCloudModels.length > 0
      ? explicitCloudModels
      : parsedVaultlens.config.cloud_models && parsedVaultlens.config.cloud_models.length > 0
        ? [...parsedVaultlens.config.cloud_models]
        : assembledIndividualModels.length > 0
          ? [...assembledIndividualModels, ...BASELINE_SERVER_CLOUD_MODELS]
          : undefined;

  const models = normalizeServerModelsList(candidateModels, defaultModel);

  const cloudEnabled = readRemoteBoolean(sdk, rc, 'cloud_enabled');
  const searchEnabled = readRemoteBoolean(sdk, rc, 'google_search_enabled');
  const urlContextEnabled = readRemoteBoolean(sdk, rc, 'url_context_enabled');
  const liveEnabled = readRemoteBoolean(sdk, rc, 'live_voice_enabled');
  const syncEnabled = readRemoteBoolean(sdk, rc, 'sync_enabled');

  const routingConfig: RoutingConfig = {
    ...DEFAULT_CONFIG,
    ...parsedVaultlens.config,
    cloud_model: defaultModel,
    cloud_models: [...models],
    ...(cloudEnabled !== undefined ? { cloud_enabled: cloudEnabled } : {}),
    ...(searchEnabled !== undefined ? { search_enabled: searchEnabled } : {}),
    ...(urlContextEnabled !== undefined ? { url_context_enabled: urlContextEnabled } : {}),
    ...(liveEnabled !== undefined ? { live_enabled: liveEnabled } : {}),
    ...(syncEnabled !== undefined ? { sync_enabled: syncEnabled } : {}),
  };

  return {
    hasRemote,
    ...(parsedVaultlens.version !== undefined ? { version: parsedVaultlens.version } : {}),
    defaultModel,
    models,
    routingConfig,
  };
}

/** Manual broker adapter building block. Never initialize or fetch on local boot. */
export async function prepareRemoteConfig() {
  const sdk = await import('firebase/remote-config');
  return (app: FirebaseApp, registry: ServiceRegistry, fallbackModel?: string) => {
    if (registry.signal.aborted || !app.options.projectId) throw new Error('POLICY_DENIED');
    const project = app.options.projectId;
    const rc = sdk.getRemoteConfig(app);
    rc.settings = { minimumFetchIntervalMillis: CONFIG_FETCH_INTERVAL, fetchTimeoutMillis: CONFIG_FETCH_TIMEOUT };
    let pending = false;
    let lastAttempt = 0;
    return {
      begin(signal: AbortSignal): Promise<ConfigSnapshot | null> {
        const now = Date.now();
        if (
          pending ||
          signal.aborted ||
          registry.signal.aborted ||
          now < lastAttempt ||
          (lastAttempt !== 0 && now - lastAttempt < CONFIG_FETCH_INTERVAL)
        ) {
          return Promise.resolve(null);
        }
        pending = true;
        return sdk
          .fetchAndActivate(rc)
          .then(() => {
            if (signal.aborted || registry.signal.aborted) return null;
            const resolved = resolveRemoteParameters(sdk, rc, fallbackModel);
            const settleNow = Date.now();
            const rawFetchedAt = rc.fetchTimeMillis;
            const fetchedAt =
              Number.isSafeInteger(rawFetchedAt) &&
              rawFetchedAt > 0 &&
              rawFetchedAt <= settleNow &&
              settleNow - rawFetchedAt < CONFIG_MAX_AGE
                ? rawFetchedAt
                : settleNow;

            if (!resolved.hasRemote) {
              if (!fallbackModel) return null;
              const fallback = parseConfig(
                {
                  schema: 1,
                  version: 1,
                  config: { ...DEFAULT_CONFIG, cloud_model: fallbackModel, live_enabled: true, sync_enabled: true },
                },
                project,
                fetchedAt,
                settleNow,
              );
              if (fallback) lastAttempt = settleNow;
              return fallback;
            }

            writeServerCloudModels({
              defaultModel: resolved.defaultModel,
              models: resolved.models,
              source: 'server',
              fetchedAt: settleNow,
            });

            const version = Math.max(2, resolved.version ?? 0, Math.trunc(settleNow / 1000));
            const snapshot = parseConfig(
              {
                schema: 1,
                version,
                config: resolved.routingConfig,
              },
              project,
              fetchedAt,
              settleNow,
            );
            if (snapshot) lastAttempt = settleNow;
            return snapshot;
          })
          .catch(() => null)
          .finally(() => {
            pending = false;
          });
      },
    };
  };
}

const inflightPublicFetches = new Map<string, Promise<void>>();

/**
 * Lightweight boot helper that fetches server-configured Remote Config models
 * without blocking local boot so the Welcome Screen displays live server options.
 */
export async function fetchPublicServerModels(config: PublicFirebaseConfig, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted || !config?.projectId || !config.apiKey || !config.appId || config.projectId === 'vaultlens-disabled') {
    return;
  }
  const existingTask = inflightPublicFetches.get(config.projectId);
  if (existingTask) return existingTask;

  const task = (async () => {
    try {
      const [appSdk, rcSdk] = await Promise.all([
        import('firebase/app'),
        import('firebase/remote-config'),
      ]);
      if (signal?.aborted) return;
      const apps = appSdk.getApps();
      const matching = apps.find(
        a => (a.name === 'vaultlens-rc' || a.name === 'vaultlens-online') && a.options.projectId === config.projectId,
      );
      const rcAppName = apps.some(a => a.name === 'vaultlens-rc')
        ? `vaultlens-rc-${config.projectId}`
        : 'vaultlens-rc';
      const app =
        matching ??
        apps.find(a => a.name === rcAppName) ??
        appSdk.initializeApp(
          {
            apiKey: config.apiKey,
            appId: config.appId,
            projectId: config.projectId,
            authDomain: config.authDomain,
          },
          rcAppName,
        );
      const rc = rcSdk.getRemoteConfig(app);
      rc.settings = { minimumFetchIntervalMillis: CONFIG_FETCH_INTERVAL, fetchTimeoutMillis: CONFIG_FETCH_TIMEOUT };
      await rcSdk.fetchAndActivate(rc);
      if (signal?.aborted) return;
      const resolved = resolveRemoteParameters(rcSdk, rc);
      if (resolved.hasRemote || rc.lastFetchStatus === 'success') {
        writeServerCloudModels({
          defaultModel: resolved.defaultModel,
          models: resolved.models,
          source: 'server',
          fetchedAt: Date.now(),
        });
      }
    } catch {
      // Best-effort boot fetch; baseline server models remain active when offline.
    } finally {
      inflightPublicFetches.delete(config.projectId);
    }
  })();

  inflightPublicFetches.set(config.projectId, task);
  return task;
}
