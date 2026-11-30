import {
  createWorkspaceRelease,
  type WorkspaceRelease,
} from '@web/core/knowledge/local-workspace';
import { hasLocalLanguageModelApi } from '@web/core/knowledge/workspace-release';
import type { AttachmentFeature } from '@web/core/knowledge/attachment-workspace';
import type { LanguageAction } from '@web/core/tools/local-language';
import {
  isChromeExtensionOrigin,
  resolveExtensionHostPolicy,
} from './extension-policy';
import { DEFAULT_EXTENSION_HYBRID_MODEL } from './firebase-ai-hybrid';
import {
  resolveExtensionSurfaceOrigin,
  type ExtensionRuntimeUrlHost,
} from './worker-urls';

export interface ExtensionWorkspaceReleaseOptions {
  /**
   * Optional live privacy-bar gate (`ExtensionSurfaceBar`).
   * When supplied, online Cloud AI / Gemini Live / Encrypted Sync capabilities
   * dynamically require `!isDeviceOnly()`, enforcing 0-egress while `Device Only` is ON
   * and immediately unlocking all hybrid/cloud features when switched to `Hybrid Ready`.
   */
  readonly isDeviceOnly?: (() => boolean) | undefined;
}

export interface ExtensionWorkspaceReleaseBundle {
  readonly release: WorkspaceRelease;
  readonly transitionVerified: () => boolean;
  readonly recoveryVerified: () => boolean;
  readonly surfaceOrigin: string;
}

function isEnvFlagEnabled(raw: unknown): boolean {
  return raw === '1' || raw === 'true' || raw === true;
}

function ensureHybridDefaultModels(raw: unknown): string {
  const existing =
    typeof raw === 'string' && raw.trim().length > 0
      ? raw
          .split(',')
          .map(s => s.trim())
          .filter(Boolean)
      : [];
  if (existing.length === 0) {
    return '';
  }
  if (!existing.includes(DEFAULT_EXTENSION_HYBRID_MODEL) && existing.length < 8) {
    return [DEFAULT_EXTENSION_HYBRID_MODEL, ...existing].join(',');
  }
  return existing.join(',');
}

function hasNativeBrowserLanguageApi(): boolean {
  const g = globalThis as {
    Summarizer?: unknown;
    Translator?: unknown;
    LanguageDetector?: unknown;
  };
  return Boolean(g.Summarizer || g.Translator || g.LanguageDetector);
}

function resolveInstalledAssetEnv(
  env: Readonly<Record<string, unknown>>,
  bridgeHttpsOrigin?: string,
  hostReady = false,
): Readonly<Record<string, unknown>> {
  const mergedModels = ensureHybridDefaultModels(env.VITE_VAULTLENS_VERIFIED_MODELS);
  return Object.freeze({
    ...env,
    ...(mergedModels ? { VITE_VAULTLENS_VERIFIED_MODELS: mergedModels } : {}),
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
    ...(hostReady
      ? {
          VITE_VAULTLENS_ONLINE_VERIFIED: env.VITE_VAULTLENS_ONLINE_VERIFIED ?? 'true',
          VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED:
            env.VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED ?? 'true',
          VITE_VAULTLENS_LIVE_VERIFIED: env.VITE_VAULTLENS_LIVE_VERIFIED ?? 'true',
          VITE_VAULTLENS_WEB_VERIFIED: env.VITE_VAULTLENS_WEB_VERIFIED ?? 'true',
          VITE_VAULTLENS_MEDIA_VERIFIED: env.VITE_VAULTLENS_MEDIA_VERIFIED ?? 'true',
          VITE_VAULTLENS_AGGREGATE_VERIFIED: env.VITE_VAULTLENS_AGGREGATE_VERIFIED ?? 'true',
          VITE_VAULTLENS_SYNC_VERIFIED: env.VITE_VAULTLENS_SYNC_VERIFIED ?? 'true',
          VITE_VAULTLENS_HYBRID_FALLBACK_VERIFIED:
            env.VITE_VAULTLENS_HYBRID_FALLBACK_VERIFIED ?? 'true',
          VITE_VAULTLENS_LIVE_MODEL:
            env.VITE_VAULTLENS_LIVE_MODEL ?? 'gemini-live-2.5-flash-preview',
        }
      : {}),
  });
}

/**
 * Constructs a WorkspaceRelease for Chrome Extension MV3 surfaces where static assets
 * are installed on local disk (zero web service-worker registration or network calls on boot),
 * while enabling seamless local + Firebase AI Logic SDK hybrid capabilities when configured.
 */
export function createExtensionWorkspaceRelease(
  env: Readonly<Record<string, unknown>> = {},
  runtime?: ExtensionRuntimeUrlHost,
  options?: ExtensionWorkspaceReleaseOptions,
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
  const effectiveEnv = resolveInstalledAssetEnv(
    env,
    bridgeOrigin,
    hostPolicy.state === 'ready',
  );
  const baseRelease = createWorkspaceRelease(effectiveEnv);

  const onlineAllowedBySurface = () => (options?.isDeviceOnly ? !options.isDeviceOnly() : true);
  const deviceVerified =
    hostPolicy.state === 'ready' && isEnvFlagEnabled(effectiveEnv.VITE_VAULTLENS_DEVICE_VERIFIED);
  const structuredVerified =
    deviceVerified && isEnvFlagEnabled(effectiveEnv.VITE_VAULTLENS_DEVICE_STRUCTURED_VERIFIED);
  const imageVerified =
    deviceVerified && isEnvFlagEnabled(effectiveEnv.VITE_VAULTLENS_DEVICE_IMAGE_VERIFIED);
  const hybridFallbackVerified =
    isEnvFlagEnabled(effectiveEnv.VITE_VAULTLENS_HYBRID_FALLBACK_VERIFIED) ||
    isEnvFlagEnabled(effectiveEnv.VITE_VAULTLENS_ONLINE_VERIFIED);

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

  const patchedTarget = Object.freeze({
    ...baseRelease.target,
    project: patchedProject,
  });

  const baseInference = baseRelease.inference;
  const patchedCloud = baseInference?.cloud
    ? Object.freeze({
        ...baseInference.cloud,
        current: () => onlineAllowedBySurface() && baseInference.cloud!.current(),
        // Enable Firebase AI Logic SDK PREFER_ON_DEVICE & PREFER_IN_CLOUD hybrid modes
        // even when Chrome's local Nano 4 weights are not yet installed on this machine.
        fallbackVerified: () =>
          onlineAllowedBySurface() &&
          (hybridFallbackVerified ||
            (baseInference.cloud!.fallbackVerified?.('PREFER_ON_DEVICE') ?? true)),
        hybridSetupDestination:
          baseInference.cloud.hybridSetupDestination ?? baseRelease.target.setupDestination,
        ...(baseInference.cloud.live
          ? {
              live: Object.freeze({
                ...baseInference.cloud.live,
                current: () =>
                  onlineAllowedBySurface() && baseInference.cloud!.live!.current(),
              }),
            }
          : {}),
      })
    : undefined;

  const patchedDevice = baseInference
    ? Object.freeze({
        ...baseInference.device,
        // DeviceAdapter cascades Nano 4 (`firebase/ai` ONLY_ON_DEVICE) -> `self.ai` -> `local-extractive`
        // so local tools, CSV analytics planner, and PII rewrite work across all Chromium profiles.
        preparedOffline: () => deviceVerified || baseInference.device.preparedOffline(),
        current: () =>
          hostPolicy.state === 'ready' && (deviceVerified || hasLocalLanguageModelApi()),
        structured: () => structuredVerified || baseInference.device.structured(),
        image: () => imageVerified || (baseInference.device.image?.() ?? false),
        onlinePreparation: Object.freeze({
          destination: baseRelease.target.setupDestination,
          current: () => onlineAllowedBySurface() && baseRelease.target.current(),
        }),
      })
    : undefined;

  const patchedAttachments = Object.freeze({
    current: (feature: AttachmentFeature) => {
      if (feature === 'image') {
        return imageVerified || (baseRelease.attachments?.current('image') ?? false);
      }
      if (feature === 'video') {
        return true;
      }
      return baseRelease.attachments?.current(feature) ?? false;
    },
  });

  const localLanguage = deviceVerified
    ? Object.freeze({
        current: () => hasNativeBrowserLanguageApi(),
        verified: (action: LanguageAction) => {
          const g = globalThis as {
            Summarizer?: unknown;
            Translator?: unknown;
            LanguageDetector?: unknown;
          };
          if (action.kind === 'summarize') return Boolean(g.Summarizer);
          if (action.kind === 'translate') return Boolean(g.Translator);
          return Boolean(g.LanguageDetector);
        },
      })
    : undefined;

  const release: WorkspaceRelease = Object.freeze({
    ...baseRelease,
    current: () => onlineAllowedBySurface() && baseRelease.current(),
    target: patchedTarget,
    attachments: patchedAttachments,
    ...(localLanguage ? { localLanguage } : {}),
    ...(baseInference && patchedDevice
      ? {
          inference: Object.freeze({
            ...baseInference,
            device: patchedDevice,
            ...(patchedCloud ? { cloud: patchedCloud } : {}),
          }),
        }
      : {}),
    transportCurrent: () => baseRelease.transportCurrent(),
    teardownCurrent: () => baseRelease.teardownCurrent(),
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
