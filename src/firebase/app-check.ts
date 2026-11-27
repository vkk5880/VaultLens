import type { FirebaseApp } from 'firebase/app';
import type { AppCheck } from 'firebase/app-check';
import type { ProjectPolicy } from './project-policy';
import type { ServiceRegistry } from './service-registry';

/** Prepare code before admission; invoke returned initializer only from authorized handoff. */
export async function prepareAppCheck() {
 const sdk = await import('firebase/app-check');
 return (app: FirebaseApp, policy: ProjectPolicy, registry: ServiceRegistry): AppCheck => {
  if (registry.signal.aborted || app.options.projectId !== policy.projectId ||
      globalThis.location?.origin !== policy.origin ||
      !policy.allowedOrigins.includes(policy.origin) ||
      (globalThis as { FIREBASE_APPCHECK_DEBUG_TOKEN?: unknown }).FIREBASE_APPCHECK_DEBUG_TOKEN) {
   throw new Error('POLICY_DENIED');
  }
  const check = sdk.initializeAppCheck(app, {
   provider: new sdk.ReCaptchaEnterpriseProvider(policy.siteKey),
   isTokenAutoRefreshEnabled: false,
  });
  registry.add('app-check', () => sdk.setTokenAutoRefreshEnabled(check, false));
  return check;
 };
}
