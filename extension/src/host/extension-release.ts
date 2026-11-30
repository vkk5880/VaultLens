import {
  createWorkspaceRelease,
  type WorkspaceRelease,
} from '@web/core/knowledge/local-workspace';
import {
  isChromeExtensionOrigin,
  resolveExtensionHostPolicy,
} from './extension-policy';
import {
  resolveExtensionSurfaceOrigin,
  type ExtensionRuntimeUrlHost,
} from './worker-urls';

export interface ExtensionWorkspaceReleaseBundle {
  readonly release: WorkspaceRelease;
  readonly transitionVerified: () => boolean;
  readonly recoveryVerified: () => boolean;
  readonly surfaceOrigin: string;
}

function resolveInstalledAssetEnv(
  env: Readonly<Record<string, unknown>>,
  bridgeHttpsOrigin?: string,
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    ...env,
    ...(bridgeHttpsOrigin
      ? {
          VITE_FIREBASE_ORIGIN: bridgeHttpsOrigin,
          VITE_FIREBASE_ALLOWED_ORIGINS: bridgeHttpsOrigin,
        }
      : {}),
    // MV3 extension pages enforce strict 'self' 'wasm-unsafe-eval' CSP and never load reCAPTCHA scripts.
    VITE_FIREBASE_APP_CHECK_SITE_KEY: '',
    // Packaged MV3 extension assets live on local disk without requiring web SW cache staging.
    VITE_VAULTLENS_BACKUP_VERIFIED: env.VITE_VAULTLENS_BACKUP_VERIFIED ?? 'true',
    VITE_VAULTLENS_OFFICE_VERIFIED: env.VITE_VAULTLENS_OFFICE_VERIFIED ?? 'true',
  });
}

/**
 * Constructs a WorkspaceRelease for Chrome Extension MV3 surfaces where static assets
 * are installed on local disk (zero web service-worker registration or network calls on boot).
 */
export function createExtensionWorkspaceRelease(
  env: Readonly<Record<string, unknown>> = {},
  runtime?: ExtensionRuntimeUrlHost,
): ExtensionWorkspaceReleaseBundle {
  const surfaceOrigin = resolveExtensionSurfaceOrigin(runtime);
  const hostPolicy = resolveExtensionHostPolicy(env, surfaceOrigin);
  const isExtensionRuntime = isChromeExtensionOrigin(surfaceOrigin);
  const needsExtensionOriginBridge =
    hostPolicy.state === 'ready' &&
    isExtensionRuntime &&
    (typeof env.VITE_FIREBASE_ORIGIN !== 'string' ||
      env.VITE_FIREBASE_ORIGIN.trim().length === 0);
  const bridgeOrigin = needsExtensionOriginBridge
    ? `https://${hostPolicy.projectId}.web.app`
    : undefined;
  const effectiveEnv = resolveInstalledAssetEnv(env, bridgeOrigin);
  const baseRelease = createWorkspaceRelease(effectiveEnv);

  const shouldPatchExtensionOrigin = hostPolicy.state === 'ready' && isExtensionRuntime;
  const patchedProject = Object.freeze({
    ...baseRelease.target.project,
    ...(shouldPatchExtensionOrigin
      ? {
          origin: hostPolicy.origin,
          allowedOrigins: hostPolicy.allowedOrigins,
        }
      : {}),
    siteKey: '',
  });

  const release: WorkspaceRelease =
    baseRelease.target.project.siteKey === '' && !shouldPatchExtensionOrigin
      ? baseRelease
      : Object.freeze({
          ...baseRelease,
          target: Object.freeze({
            ...baseRelease.target,
            project: patchedProject,
          }),
        });

  const transitionVerified = () => true;
  const recoveryVerified = () => release.backupCurrent?.() === true;

  return Object.freeze({
    release,
    transitionVerified,
    recoveryVerified,
    surfaceOrigin,
  });
}
