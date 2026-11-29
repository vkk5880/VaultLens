import type { FirebaseApp } from 'firebase/app';
import type { AppCheck } from 'firebase/app-check';
import { isAuthorizedOrigin, isLoopbackOrigin } from './project-policy';
import type { ProjectPolicy } from './project-policy';
import type { ServiceRegistry } from './service-registry';

/** Prepare code before admission; invoke returned initializer only from authorized handoff. */
export async function prepareAppCheck() {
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
    const siteKey = policy.siteKey?.trim() ?? '';
    if (!siteKey) {
      return null;
    }
    const hasDebugToken = Boolean(
      (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN,
    );
    if (hasDebugToken && policy.environment === 'prod' && (!runtimeOrigin || !isLoopbackOrigin(runtimeOrigin))) {
      throw new Error('POLICY_DENIED');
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
