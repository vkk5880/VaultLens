import type { FirebaseApp } from 'firebase/app';
import type { AppCheck, AppCheckToken } from 'firebase/app-check';
import { isAuthorizedOrigin } from '@web/firebase/project-policy';
import type { ProjectPolicy } from '@web/firebase/project-policy';
import type { ServiceRegistry } from '@web/firebase/service-registry';

const SESSION_STORAGE_KEY = 'vaultlens.ext.appCheckSessionToken';
const CACHE_EXPIRY_SKEW_MS = 30_000;
const DEFAULT_TOKEN_TTL_MS = 3_600_000;

interface CachedJwt {
  readonly token: string;
  readonly expireTimeMillis: number;
  readonly sourceDebugToken: string;
}

let inMemoryDebugToken = '';
const initializedApps = new WeakMap<FirebaseApp, AppCheck>();
const cachedTokens = new WeakMap<FirebaseApp, CachedJwt>();

function readChromeSessionStorage():
  | {
      get?: (keys: string | string[]) => Promise<Record<string, unknown>>;
      set?: (items: Record<string, unknown>) => Promise<void>;
      remove?: (keys: string | string[]) => Promise<void>;
    }
  | undefined {
  const chromeGlobal = (globalThis as { chrome?: { storage?: { session?: unknown } } }).chrome;
  return chromeGlobal?.storage?.session as
    | {
        get?: (keys: string | string[]) => Promise<Record<string, unknown>>;
        set?: (items: Record<string, unknown>) => Promise<void>;
        remove?: (keys: string | string[]) => Promise<void>;
      }
    | undefined;
}

function parseGoogleDurationMs(ttl: unknown): number {
  if (typeof ttl !== 'string') {
    return DEFAULT_TOKEN_TTL_MS;
  }
  const match = /^([0-9]+(?:\.[0-9]+)?)s$/.exec(ttl.trim());
  if (!match) {
    return DEFAULT_TOKEN_TTL_MS;
  }
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : DEFAULT_TOKEN_TTL_MS;
}

/**
 * Reads the runtime App Check debug token from memory or `chrome.storage.session`.
 * Never reads build-time env vars or bundled literals so zero secrets ship in `dist/`.
 */
export async function getExtensionAppCheckDebugToken(): Promise<string> {
  if (inMemoryDebugToken) {
    return inMemoryDebugToken;
  }
  const sessionStorage = readChromeSessionStorage();
  if (sessionStorage?.get) {
    try {
      const result = await sessionStorage.get(SESSION_STORAGE_KEY);
      const value = result?.[SESSION_STORAGE_KEY];
      if (typeof value === 'string' && value.trim().length > 0) {
        inMemoryDebugToken = value.trim();
        return inMemoryDebugToken;
      }
    } catch {
      // Ignore storage access failures in non-extension test environments
    }
  }
  return '';
}

export function hasExtensionAppCheckDebugToken(): boolean {
  return inMemoryDebugToken.length > 0;
}

export async function setExtensionAppCheckDebugToken(token: string): Promise<void> {
  const trimmed = token.trim();
  inMemoryDebugToken = trimmed;
  const sessionStorage = readChromeSessionStorage();
  if (!trimmed) {
    await clearExtensionAppCheckDebugToken();
    return;
  }
  if (sessionStorage?.set) {
    try {
      await sessionStorage.set({ [SESSION_STORAGE_KEY]: trimmed });
    } catch {
      // Memory fallback remains active
    }
  }
}

export async function clearExtensionAppCheckDebugToken(): Promise<void> {
  inMemoryDebugToken = '';
  const sessionStorage = readChromeSessionStorage();
  if (sessionStorage?.remove) {
    try {
      await sessionStorage.remove(SESSION_STORAGE_KEY);
    } catch {
      // Memory already cleared
    }
  }
}

export function clearExtensionAppCheckCacheForApp(app: FirebaseApp): void {
  cachedTokens.delete(app);
}

async function exchangeDebugTokenForJwt(
  app: FirebaseApp,
  debugToken: string,
): Promise<AppCheckToken> {
  const existing = cachedTokens.get(app);
  if (
    existing &&
    existing.sourceDebugToken === debugToken &&
    existing.expireTimeMillis - CACHE_EXPIRY_SKEW_MS > Date.now()
  ) {
    return {
      token: existing.token,
      expireTimeMillis: existing.expireTimeMillis,
    };
  }

  const projectId = app.options.projectId?.trim() ?? '';
  const appId = app.options.appId?.trim() ?? '';
  const apiKey = app.options.apiKey?.trim() ?? '';
  if (!projectId || !appId || !apiKey) {
    throw new Error('APP_CHECK_CONFIG_MISSING');
  }

  const endpoint = `https://firebaseappcheck.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/apps/${encodeURIComponent(appId)}:exchangeDebugToken?key=${encodeURIComponent(apiKey)}`;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ debugToken }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`APP_CHECK_DEBUG_EXCHANGE_FAILED (${response.status}): ${detail.slice(0, 160)}`);
  }

  const payload = (await response.json()) as { readonly token?: unknown; readonly ttl?: unknown };
  if (typeof payload.token !== 'string' || !payload.token) {
    throw new Error('APP_CHECK_DEBUG_EXCHANGE_EMPTY');
  }

  const expireTimeMillis = Date.now() + parseGoogleDurationMs(payload.ttl);
  cachedTokens.set(app, {
    token: payload.token,
    expireTimeMillis,
    sourceDebugToken: debugToken,
  });
  return {
    token: payload.token,
    expireTimeMillis,
  };
}

/**
 * Attaches MV3-safe `CustomProvider` App Check to `app` when a runtime session debug token
 * is present. Idempotent per `FirebaseApp` instance; returns `null` when no token is set.
 */
export async function ensureExtensionAppCheck(app: FirebaseApp): Promise<AppCheck | null> {
  const existing = initializedApps.get(app);
  if (existing) {
    return existing;
  }

  const debugToken = await getExtensionAppCheckDebugToken();
  if (!debugToken) {
    return null;
  }

  const sdk = await import('firebase/app-check');
  const check = sdk.initializeAppCheck(app, {
    provider: new sdk.CustomProvider({
      getToken: async () => {
        const activeToken = await getExtensionAppCheckDebugToken();
        if (!activeToken) {
          throw new Error('APP_CHECK_DEBUG_TOKEN_MISSING');
        }
        return exchangeDebugTokenForJwt(app, activeToken);
      },
    }),
    isTokenAutoRefreshEnabled: true,
  });

  initializedApps.set(app, check);
  return check;
}

/**
 * MV3 replacement for `@web/firebase/app-check#prepareAppCheck`.
 * Avoids `ReCaptchaEnterpriseProvider` (blocked by MV3 CSP) and uses `CustomProvider`
 * with the runtime session debug token when provided.
 */
export async function prepareAppCheck() {
  const sdk = await import('firebase/app-check');
  await getExtensionAppCheckDebugToken();
  return (app: FirebaseApp, policy: ProjectPolicy, registry: ServiceRegistry): AppCheck | null => {
    const runtimeOrigin = globalThis.location?.origin;
    if (
      registry.signal.aborted ||
      app.options.projectId !== policy.projectId ||
      !isAuthorizedOrigin(policy, runtimeOrigin)
    ) {
      throw new Error('POLICY_DENIED');
    }

    const existing = initializedApps.get(app);
    if (existing) {
      return existing;
    }

    if (!inMemoryDebugToken) {
      return null;
    }

    try {
      const check = sdk.initializeAppCheck(app, {
        provider: new sdk.CustomProvider({
          getToken: async () => {
            const activeToken = await getExtensionAppCheckDebugToken();
            if (!activeToken) {
              throw new Error('APP_CHECK_DEBUG_TOKEN_MISSING');
            }
            return exchangeDebugTokenForJwt(app, activeToken);
          },
        }),
        isTokenAutoRefreshEnabled: true,
      });
      initializedApps.set(app, check);
      registry.add('app-check', () => {
        sdk.setTokenAutoRefreshEnabled(check, false);
        clearExtensionAppCheckCacheForApp(app);
      });
      return check;
    } catch {
      return null;
    }
  };
}
