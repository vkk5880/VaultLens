import type { FirebaseApp } from 'firebase/app';
import type { AppCheck } from 'firebase/app-check';
import { isAuthorizedOrigin, isLoopbackOrigin } from './project-policy';
import type { ProjectPolicy } from './project-policy';
import type { ServiceRegistry } from './service-registry';

/** Prepare code before admission; invoke returned initializer only from authorized handoff. */
export async function prepareAppCheck() {
  const envObj = (import.meta as { env?: Record<string, unknown> }).env;
  const isVitest = Boolean(envObj?.VITEST);
  const preOrigin = globalThis.location?.origin;
  const preEnvToken = isVitest ? '' : (envObj?.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN ?? '');
  if (
    typeof preEnvToken === 'string' &&
    preEnvToken.trim() &&
    preOrigin &&
    isLoopbackOrigin(preOrigin) &&
    !(globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN
  ) {
    (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN =
      preEnvToken.trim() === 'true' ? true : preEnvToken.trim();
  }
  const sdk = await import('firebase/app-check');
  return (app: FirebaseApp, policy: ProjectPolicy, registry: ServiceRegistry): AppCheck | null => {
    const runtimeOrigin = globalThis.location?.origin;
    if (
      registry.signal.aborted ||
      app.options.projectId !== policy.projectId ||
      !isAuthorizedOrigin(policy, runtimeOrigin)
    ) {
      throw new Error('POLICY_DENIED');
    }
    const envDebugToken = isVitest ? '' : (envObj?.VITE_FIREBASE_APP_CHECK_DEBUG_TOKEN ?? '');
    if (
      typeof envDebugToken === 'string' &&
      envDebugToken.trim() &&
      runtimeOrigin &&
      isLoopbackOrigin(runtimeOrigin) &&
      !(globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN
    ) {
      (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN =
        envDebugToken.trim() === 'true' ? true : envDebugToken.trim();
    }
    const rawDebugToken = (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN;
    const hasDebugToken = Boolean(rawDebugToken);
    if (hasDebugToken && policy.environment === 'prod' && (!runtimeOrigin || !isLoopbackOrigin(runtimeOrigin))) {
      throw new Error('POLICY_DENIED');
    }
    const siteKey = policy.siteKey?.trim() ?? '';
    if (!siteKey) {
      if (
        typeof rawDebugToken === 'string' &&
        rawDebugToken.trim() &&
        runtimeOrigin &&
        isLoopbackOrigin(runtimeOrigin) &&
        app.options.apiKey &&
        app.options.appId &&
        app.options.projectId
      ) {
        try {
          const CustomProviderCtor = sdk.CustomProvider;
          if (typeof CustomProviderCtor !== 'function') return null;
          const debugSecret = rawDebugToken.trim();
          const check = sdk.initializeAppCheck(app, {
            provider: new CustomProviderCtor({
              getToken: async () => {
                const url = `https://content-firebaseappcheck.googleapis.com/v1/projects/${encodeURIComponent(app.options.projectId!)}/apps/${encodeURIComponent(app.options.appId!)}:exchangeDebugToken?key=${encodeURIComponent(app.options.apiKey!)}`;
                const res = await fetch(url, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ debug_token: debugSecret, limited_use: true }),
                });
                if (!res.ok) throw new Error('ATTESTATION_DENIED');
                const body = (await res.json()) as { token?: string; ttl?: string };
                if (!body.token) throw new Error('ATTESTATION_DENIED');
                const ttlSeconds = body.ttl ? Number.parseFloat(body.ttl) : 300;
                return {
                  token: body.token,
                  expireTimeMillis: Date.now() + (Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds * 1000 : 300_000),
                };
              },
            }),
            isTokenAutoRefreshEnabled: false,
          });
          registry.add('app-check', () => sdk.setTokenAutoRefreshEnabled(check, false));
          return check;
        } catch {
          return null;
        }
      }
      return null;
    }
    try {
      const check = sdk.initializeAppCheck(app, {
        provider: new sdk.ReCaptchaEnterpriseProvider(siteKey),
        isTokenAutoRefreshEnabled: false,
      });
      registry.add('app-check', () => sdk.setTokenAutoRefreshEnabled(check, false));
      return check;
    } catch {
      return null;
    }
  };
}
