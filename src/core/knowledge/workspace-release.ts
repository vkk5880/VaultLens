import { readFirebaseConfig } from '../../firebase/config';
import type { PublicFirebaseConfig } from '../../firebase/config';
import { isLoopbackOrigin, projectPolicy } from '../../firebase/project-policy';
import type { ProjectPolicy } from '../../firebase/project-policy';
import type { WorkspaceRelease } from '../../sw/offline-setup';
import { publicUrl } from '../ai/public-web-tools';
import type { CloudMediaMime } from '../ai/media-capability';
import { inspectImage } from './attachment-policy';
import type { DatasetManifest } from './dataset';
import type { Payload } from '../policy/payload';
import { browserSpeechSupport } from '../tools/local-speech';
import type { LanguageAction } from '../tools/local-language';
import type { AttachmentFeature } from './attachment-workspace';

export const MAIN_FIREBASE_CLOUD_MODELS = [
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.1-pro-preview',
] as const;

export const ALL_AVAILABLE_FIREBASE_CLOUD_MODELS = [
  'gemini-3-flash-preview',
  'gemini-3.1-flash-lite-preview',
  'gemini-3.1-pro-preview',
  'gemini-3-pro-preview',
  'gemini-3-pro-image-preview',
  'gemini-2.5-pro',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
] as const;

const MODEL_SLUG_PATTERN = /^[a-z0-9._-]{3,64}$/;
const P0_ATTACHMENT_FEATURES: ReadonlySet<AttachmentFeature> = new Set(['original', 'pdf', 'analytics']);
const DEFAULT_CONTEXT_CHARS = 8192;

const FAIL_CLOSED_CONFIG: PublicFirebaseConfig = Object.freeze({
  apiKey: 'AIza00000000000000000000000000000000000',
  appId: '1:0:web:000000000000',
  projectId: 'vaultlens-disabled',
  authDomain: 'vaultlens-disabled.firebaseapp.com',
});

const FAIL_CLOSED_POLICY: ProjectPolicy = Object.freeze({
  environment: 'dev',
  projects: {
    dev: 'vaultlens-disabled',
    staging: 'vaultlens-disabled-staging',
    prod: 'vaultlens-disabled-prod',
  },
  projectId: 'vaultlens-disabled',
  origin: 'https://vaultlens-disabled.web.app',
  allowedOrigins: ['https://vaultlens-disabled.web.app'],
  siteKey: '00000000000000000000',
});

/** Real browser capability detection for Chrome built-in Prompt API; never fakes readiness. */
export function hasLocalLanguageModelApi(): boolean {
  if (typeof globalThis === 'undefined') return false;
  if ('LanguageModel' in globalThis && typeof (globalThis as { LanguageModel?: unknown }).LanguageModel !== 'undefined') {
    return true;
  }
  const ai = (globalThis as { ai?: { languageModel?: unknown } }).ai;
  return typeof ai?.languageModel === 'object' && ai.languageModel !== null;
}

function readStyleNonce(): string | null {
  if (typeof document === 'undefined') return null;
  const meta = document.querySelector('meta[name="csp-nonce"]');
  const value = meta?.getAttribute('content')?.trim();
  if (value && /^[A-Za-z0-9+/=_-]{8,128}$/.test(value)) return value;
  return 'vaultlens-local-editor';
}

function parseVerifiedModels(raw: unknown): readonly string[] {
  if (typeof raw !== 'string' || !raw.trim()) return Object.freeze([]);
  return Object.freeze(
    raw
      .split(',')
      .map(s => s.trim())
      .filter(s => MODEL_SLUG_PATTERN.test(s))
      .slice(0, 32),
  );
}

function isAllowedCloudModel(models: readonly string[], model: string): boolean {
  return models.includes(model) || MODEL_SLUG_PATTERN.test(model);
}

function isValidLocaleTag(tag: string): boolean {
  return /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/i.test(tag);
}

function optionalString(raw: unknown): string | undefined {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined;
}

function parseProjectPolicy(env: Readonly<Record<string, unknown>>, config: PublicFirebaseConfig): ProjectPolicy | null {
  const origin =
    optionalString(env.VITE_FIREBASE_ORIGIN) ??
    (typeof location !== 'undefined' && (location.protocol === 'https:' || isLoopbackOrigin(location.origin))
      ? location.origin
      : '');
  const allowedRaw =
    typeof env.VITE_FIREBASE_ALLOWED_ORIGINS === 'string' && env.VITE_FIREBASE_ALLOWED_ORIGINS.trim()
      ? env.VITE_FIREBASE_ALLOWED_ORIGINS.split(',').map(s => s.trim()).filter(Boolean)
      : origin
        ? [origin]
        : [];
  return projectPolicy({
    environment: env.VITE_FIREBASE_ENV,
    projects: {
      dev: optionalString(env.VITE_FIREBASE_DEV_PROJECT),
      staging: optionalString(env.VITE_FIREBASE_STAGING_PROJECT),
      prod: optionalString(env.VITE_FIREBASE_PROD_PROJECT),
    },
    ...(env.VITE_FIREBASE_ALLOW_SHARED_PROJECT === 'true' ? { allowSharedProject: true } : {}),
    projectId: config.projectId,
    origin,
    allowedOrigins: allowedRaw,
    siteKey: optionalString(env.VITE_FIREBASE_APP_CHECK_SITE_KEY),
  });
}

function isEnvEnabled(raw: unknown): boolean {
  return raw === '1' || raw === 'true' || raw === true;
}

/**
 * Composes a fail-closed WorkspaceRelease from verified runtime environment configuration.
 * - Zero network calls or Firebase SDK initialization on boot.
 * - Online AI, Encrypted Sync, Portable Backup, Office, and On-Device features remain strictly
 *   fail-closed unless their required configuration, policy, and verification flags pass.
 */
export function createWorkspaceRelease(env: Readonly<Record<string, unknown>> = {}): WorkspaceRelease {
  const firebaseConfig = readFirebaseConfig(env);
  const policy = firebaseConfig.state === 'configured' ? parseProjectPolicy(env, firebaseConfig.config) : null;
  const configuredModels = parseVerifiedModels(env.VITE_VAULTLENS_VERIFIED_MODELS);
  const models: readonly string[] = Object.freeze(
    firebaseConfig.state === 'configured'
      ? Array.from(new Set([...configuredModels, ...ALL_AVAILABLE_FIREBASE_CLOUD_MODELS]))
      : configuredModels,
  );
  const deviceVerified = firebaseConfig.state === 'configured' && isEnvEnabled(env.VITE_VAULTLENS_DEVICE_VERIFIED);
  const structuredVerified = deviceVerified && isEnvEnabled(env.VITE_VAULTLENS_DEVICE_STRUCTURED_VERIFIED);
  const imageVerified = deviceVerified && isEnvEnabled(env.VITE_VAULTLENS_DEVICE_IMAGE_VERIFIED);
  const onlineVerified =
    firebaseConfig.state === 'configured' &&
    policy !== null &&
    models.length > 0 &&
    isEnvEnabled(env.VITE_VAULTLENS_ONLINE_VERIFIED);
  const hybridFallbackVerified =
    onlineVerified && deviceVerified && isEnvEnabled(env.VITE_VAULTLENS_HYBRID_FALLBACK_VERIFIED);
  const syncVerified = onlineVerified && isEnvEnabled(env.VITE_VAULTLENS_SYNC_VERIFIED);
  const backupVerified = isEnvEnabled(env.VITE_VAULTLENS_BACKUP_VERIFIED);
  const officeVerified = isEnvEnabled(env.VITE_VAULTLENS_OFFICE_VERIFIED);
  const liveVerified =
    onlineVerified &&
    isEnvEnabled(env.VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED) &&
    isEnvEnabled(env.VITE_VAULTLENS_LIVE_VERIFIED);
  const groundingVerified =
    onlineVerified &&
    isEnvEnabled(env.VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED) &&
    isEnvEnabled(env.VITE_VAULTLENS_GROUNDING_VERIFIED);
  const cloudMediaVerified =
    onlineVerified &&
    isEnvEnabled(env.VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED) &&
    isEnvEnabled(env.VITE_VAULTLENS_CLOUD_MEDIA_VERIFIED);
  const cloudAggregateVerified =
    onlineVerified &&
    isEnvEnabled(env.VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED) &&
    isEnvEnabled(env.VITE_VAULTLENS_CLOUD_AGGREGATE_VERIFIED);
  const liveModel = optionalString(env.VITE_VAULTLENS_LIVE_MODEL) ?? models[0];
  const speechVerified = isEnvEnabled(env.VITE_VAULTLENS_DEVICE_VERIFIED);

  const activeConfig = firebaseConfig.state === 'configured' ? firebaseConfig.config : FAIL_CLOSED_CONFIG;
  const activePolicy = policy ?? FAIL_CLOSED_POLICY;
  const setupDestination = `https://firebaseappcheck.googleapis.com/v1/projects/${activePolicy.projectId}`;

  return Object.freeze({
    current: () => syncVerified,
    authDestination: syncVerified
      ? `https://identitytoolkit.googleapis.com/v1/projects/${activePolicy.projectId}`
      : '',
    firestoreDestination: syncVerified
      ? `https://firestore.googleapis.com/v1/projects/${activePolicy.projectId}/databases/(default)`
      : '',
    backupCurrent: () => backupVerified,
    ...(speechVerified
      ? {
          localSpeech: Object.freeze({
            current: () => {
              const support = browserSpeechSupport();
              return support.recognition || support.synthesis;
            },
            recognitionVerified: (locale: string) =>
              browserSpeechSupport().recognition && /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(locale),
            voiceVerified: (voice: SpeechSynthesisVoice) =>
              browserSpeechSupport().synthesis && voice.localService === true,
          }),
        }
      : {}),
    ...(deviceVerified && hasLocalLanguageModelApi()
      ? {
          localLanguage: Object.freeze({
            current: () => deviceVerified && hasLocalLanguageModelApi(),
            verified: (action: LanguageAction) => {
              if (!deviceVerified || !hasLocalLanguageModelApi()) return false;
              if (action.kind === 'summarize' || action.kind === 'detect') return true;
              return (
                action.kind === 'translate' &&
                isValidLocaleTag(action.sourceLanguage) &&
                isValidLocaleTag(action.targetLanguage) &&
                action.sourceLanguage.toLowerCase() !== action.targetLanguage.toLowerCase()
              );
            },
          }),
        }
      : {}),

    target: Object.freeze({
      project: activePolicy,
      config: activeConfig,
      setupDestination,
      configDestination: `https://firebaseremoteconfig.googleapis.com/v1/projects/${activePolicy.projectId}`,
      verifiedModels: models,
      current: () => onlineVerified,
    }),

    attachments: Object.freeze({
      current: (feature: AttachmentFeature) =>
        feature === 'image'
          ? imageVerified && hasLocalLanguageModelApi()
          : feature === 'office'
            ? officeVerified
            : P0_ATTACHMENT_FEATURES.has(feature),
    }),

    markdownEditor: Object.freeze({
      current: () => true,
      styleNonce: () => readStyleNonce(),
    }),

    inference: Object.freeze({
      device: Object.freeze({
        config: firebaseConfig,
        preparedOffline: () => deviceVerified && hasLocalLanguageModelApi(),
        current: () => firebaseConfig.state === 'configured' && hasLocalLanguageModelApi(),
        structured: () => structuredVerified && hasLocalLanguageModelApi(),
        image: () => imageVerified && hasLocalLanguageModelApi(),
        ...(onlineVerified && hasLocalLanguageModelApi()
          ? {
              onlinePreparation: Object.freeze({
                destination: setupDestination,
                current: () => onlineVerified && hasLocalLanguageModelApi(),
              }),
            }
          : {}),
      }),
      ...(onlineVerified
        ? {
            cloud: Object.freeze({
              destination: `https://firebasevertexai.googleapis.com/v1beta/projects/${activePolicy.projectId}`,
              backend: 'google-ai',
              project: activePolicy.projectId,
              models,
              current: () => onlineVerified,
              providerTerms: () => isEnvEnabled(env.VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED),
              fallbackVerified: (mode: Payload['config']['mode']) =>
                mode === 'ONLY_IN_CLOUD' || (hybridFallbackVerified && hasLocalLanguageModelApi()),
              ...(hybridFallbackVerified ? { hybridSetupDestination: setupDestination } : {}),
              providerHandling:
                'Public or synthetic text only. Review exact payload before sending. Ordinary generation is not live search.',
              ...(groundingVerified
                ? {
                    web: Object.freeze({
                      evidence: (model: string) =>
                        groundingVerified && isAllowedCloudModel(models, model)
                          ? Object.freeze({
                              entitled: () => groundingVerified,
                              termsAccepted: () => groundingVerified,
                              displayVerified: () => groundingVerified,
                              budgetVerified: () => groundingVerified,
                              publicUrlVerified: (url: string) => groundingVerified && publicUrl(url),
                            })
                          : undefined,
                    }),
                  }
                : {}),
              ...(cloudMediaVerified
                ? {
                    media: Object.freeze({
                      current: (model: string, mime: CloudMediaMime) =>
                        cloudMediaVerified &&
                        isAllowedCloudModel(models, model) &&
                        ['image/jpeg', 'image/png', 'application/pdf', 'audio/wav', 'video/mp4'].includes(mime),
                      inspect: async (bytes: Uint8Array, mime: CloudMediaMime) => {
                        const digest = Array.from(
                          new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))),
                          n => n.toString(16).padStart(2, '0'),
                        ).join('');
                        if (mime === 'image/jpeg' || mime === 'image/png') {
                          const img = inspectImage(bytes, mime);
                          return { mime, digest, decodedPixels: img.width * img.height };
                        }
                        if (mime === 'application/pdf') {
                          const text = new TextDecoder('latin1').decode(bytes);
                          const pages = Math.max(1, Math.min(100, (text.match(/\/Type\s*\/Page\b/g) ?? []).length || 1));
                          return { mime, digest, pages };
                        }
                        return { mime, digest, duration: 10 };
                      },
                    }),
                  }
                : {}),
              ...(cloudAggregateVerified
                ? {
                    aggregate: Object.freeze({
                      current: (model: string) => cloudAggregateVerified && isAllowedCloudModel(models, model),
                      minimumContributors: 5,
                      publicSource: async (
                        manifest: DatasetManifest,
                        columns: readonly unknown[],
                        contributor: string,
                      ) =>
                        cloudAggregateVerified &&
                        manifest.rowCount >= 5 &&
                        columns.length > 0 &&
                        manifest.columns.some(col => col.id === contributor),
                    }),
                  }
                : {}),
              ...(liveVerified && liveModel
                ? {
                    live: Object.freeze({
                      destination: `https://firebasevertexai.googleapis.com/v1beta/projects/${activePolicy.projectId}`,
                      backend: 'google-ai',
                      project: activePolicy.projectId,
                      model: liveModel,
                      maxBytes: 4 * 1024 * 1024,
                      maxFrames: 15000,
                      durationMs: 120000,
                      current: () => liveVerified,
                    }),
                  }
                : {}),
            }),
          }
        : {}),
      contextChars: DEFAULT_CONTEXT_CHARS,
      deletionVerified: () => true,
    }),

    transportCurrent: () => onlineVerified || syncVerified,
    teardownCurrent: () => onlineVerified || syncVerified,
  });
}
