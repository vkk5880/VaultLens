import {
  createWorkspaceRelease,
  type WorkspaceRelease,
} from '@web/core/knowledge/local-workspace';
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
): Readonly<Record<string, unknown>> {
  return Object.freeze({
    ...env,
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
  const effectiveEnv = resolveInstalledAssetEnv(env);
  const baseRelease = createWorkspaceRelease(effectiveEnv);

  const release: WorkspaceRelease =
    baseRelease.target.project.siteKey === ''
      ? baseRelease
      : Object.freeze({
          ...baseRelease,
          target: Object.freeze({
            ...baseRelease.target,
            project: Object.freeze({
              ...baseRelease.target.project,
              siteKey: '',
            }),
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
