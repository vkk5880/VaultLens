import { readFirebaseConfig } from '@web/firebase/config';
import type { FirebaseConfigResult, PublicFirebaseConfig } from '@web/firebase/config';
import { isLoopbackOrigin } from '@web/firebase/project-policy';

const CHROME_EXTENSION_ORIGIN_PATTERN = /^chrome-extension:\/\/[a-p]{32}$/;

export type ExtensionEnvironment = 'dev' | 'staging' | 'prod';
export type ExtensionPolicyDisableReason =
  | 'INVALID_CONFIG'
  | 'PROJECT_MISMATCH'
  | 'UNAUTHORIZED_ORIGIN';

export type ExtensionHostPolicy =
  | Readonly<{
      state: 'disabled';
      reason: ExtensionPolicyDisableReason;
      origin: string;
      authorizedOrigin: boolean;
      siteKey: '';
    }>
  | Readonly<{
      state: 'ready';
      environment: ExtensionEnvironment;
      projectId: string;
      config: PublicFirebaseConfig;
      configResult: Extract<FirebaseConfigResult, { state: 'configured' }>;
      origin: string;
      authorizedOrigin: true;
      allowedOrigins: readonly string[];
      siteKey: '';
    }>;

/** Returns true only for exact `chrome-extension://<32 lowercase a-p>` origins with no path, query, or port. */
export function isChromeExtensionOrigin(origin: string): boolean {
  return typeof origin === 'string' && CHROME_EXTENSION_ORIGIN_PATTERN.test(origin);
}

/** Returns true for valid `chrome-extension://` origins or HTTP loopback dev/test origins. */
export function isAuthorizedExtensionOrigin(origin: string): boolean {
  return isChromeExtensionOrigin(origin) || isLoopbackOrigin(origin);
}

function readEnvironmentMode(value: unknown): ExtensionEnvironment | null {
  return value === 'dev' || value === 'staging' || value === 'prod' ? value : null;
}

/**
 * Resolves a frozen MV3 extension Firebase host policy without throwing on cold boot.
 * Forces `siteKey: ''` so remote reCAPTCHA Enterprise scripts are never injected under MV3 CSP.
 */
export function resolveExtensionHostPolicy(
  env: Readonly<Record<string, unknown>> = {},
  runtimeOrigin?: string,
): ExtensionHostPolicy {
  const origin = runtimeOrigin ?? globalThis.location?.origin ?? '';
  const authorizedOrigin = isAuthorizedExtensionOrigin(origin);
  const configResult = readFirebaseConfig(env);

  if (configResult.state !== 'configured') {
    return Object.freeze({
      state: 'disabled',
      reason: configResult.reason,
      origin,
      authorizedOrigin,
      siteKey: '',
    });
  }

  const environment = readEnvironmentMode(env.VITE_FIREBASE_ENV);
  if (!environment) {
    return Object.freeze({
      state: 'disabled',
      reason: 'INVALID_CONFIG',
      origin,
      authorizedOrigin,
      siteKey: '',
    });
  }

  if (!authorizedOrigin) {
    return Object.freeze({
      state: 'disabled',
      reason: 'UNAUTHORIZED_ORIGIN',
      origin,
      authorizedOrigin: false,
      siteKey: '',
    });
  }

  return Object.freeze({
    state: 'ready',
    environment,
    projectId: configResult.config.projectId,
    config: configResult.config,
    configResult,
    origin,
    authorizedOrigin: true,
    allowedOrigins: Object.freeze([origin]),
    siteKey: '',
  });
}
