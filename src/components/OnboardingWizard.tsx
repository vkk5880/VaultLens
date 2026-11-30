import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { DeviceStatus, type DeviceReadiness } from './DeviceStatus';
import { OfflineSetup } from './OfflineSetup';
import { UiButton, UiIcon, type UiIconName } from './UiButton';
import { UiSelect } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill, UiSwitch, type UiStatusTone } from './UiStatus';
import './settings.css';

export type DefaultDataSharingMode = 'NEVER' | 'CIPHERTEXT_ONLY' | 'APPROVED_CLOUD';

export type PreferredComposerMode =
  | 'auto'
  | 'prefer-device'
  | 'sanitize-cloud'
  | 'prefer-cloud'
  | 'cloud-only';

export const FIREBASE_CLOUD_MODEL_OPTIONS = [
  { value: '', label: 'Default Cloud (Firebase AI Logic)' },
  { value: 'gemini-3-flash-preview', label: 'Gemini 3 Flash' },
  { value: 'gemini-3.1-flash-lite-preview', label: 'Gemini 3.1 Flash Lite' },
  { value: 'gemini-3.1-pro-preview', label: 'Gemini 3.1 Pro' },
] as const;

export interface FirebaseCloudModelCatalogItem {
  readonly value: string;
  readonly label: string;
  readonly badge: string;
  readonly description: string;
}

export interface FirebaseCloudModelGroup {
  readonly id: string;
  readonly group: string;
  readonly label: string;
  readonly description: string;
  readonly models: readonly FirebaseCloudModelCatalogItem[];
}

export const FIREBASE_ALL_CLOUD_MODEL_GROUPS: readonly FirebaseCloudModelGroup[] = [
  {
    id: 'gemini-3-flagship',
    group: 'Gemini 3 & 3.1 Flagship Series',
    label: 'Gemini 3 & 3.1 Flagship Series',
    description:
      'Flagship Gemini 3 and 3.1 preview models via Firebase AI Logic for reasoning, low-latency chat, and multimodal generation.',
    models: [
      {
        value: 'gemini-3-flash-preview',
        label: 'Gemini 3 Flash',
        badge: 'Fast flagship',
        description: 'High-speed multimodal reasoning and responsive Cloud RAG synthesis.',
      },
      {
        value: 'gemini-3.1-flash-lite-preview',
        label: 'Gemini 3.1 Flash Lite',
        badge: 'Ultra-low latency',
        description:
          'Lightweight, cost-efficient Gemini 3.1 model tuned for instant answers and high throughput.',
      },
      {
        value: 'gemini-3.1-pro-preview',
        label: 'Gemini 3.1 Pro',
        badge: 'Deep reasoning',
        description:
          'Most capable Gemini 3.1 model for complex analysis, coding, and multi-document RAG.',
      },
      {
        value: 'gemini-3-pro-preview',
        label: 'Gemini 3 Pro',
        badge: 'Pro preview',
        description:
          'Flagship Gemini 3 Pro reasoning model for deep synthesis and structured workflows.',
      },
      {
        value: 'gemini-3-pro-image-preview',
        label: 'Gemini 3 Pro Image',
        badge: 'Multimodal image',
        description:
          'Specialized Gemini 3 Pro model supporting high-fidelity visual understanding and image generation.',
      },
    ],
  },
  {
    id: 'gemini-2-5-cloud',
    group: 'Gemini 2.5 Cloud Series',
    label: 'Gemini 2.5 Cloud Series',
    description: 'General-availability Gemini 2.5 Cloud models on Firebase AI Logic.',
    models: [
      {
        value: 'gemini-2.5-pro',
        label: 'Gemini 2.5 Pro',
        badge: 'Stable Pro',
        description:
          'General-availability deep thinking model for long-context documents and complex reasoning.',
      },
      {
        value: 'gemini-2.5-flash',
        label: 'Gemini 2.5 Flash',
        badge: 'Balanced GA',
        description:
          'General-availability workhorse balancing low latency, quality, and multimodal accuracy.',
      },
      {
        value: 'gemini-2.5-flash-lite',
        label: 'Gemini 2.5 Flash Lite',
        badge: 'Fast GA',
        description:
          'Compact general-availability model optimized for rapid everyday Q&A and summarization.',
      },
    ],
  },
] as const;

export function buildPrimaryCloudModelSelectOptions(
  activeModel: string,
): Array<{ value: string; label: string }> {
  const options: Array<{ value: string; label: string }> = FIREBASE_CLOUD_MODEL_OPTIONS.map(opt => ({
    value: opt.value,
    label: opt.label,
  }));
  const trimmed = activeModel.trim();
  if (!trimmed || options.some(opt => opt.value === trimmed)) {
    return options;
  }
  for (const group of FIREBASE_ALL_CLOUD_MODEL_GROUPS) {
    const match = group.models.find(item => item.value === trimmed);
    if (match) {
      options.push({ value: match.value, label: `${match.label} (${match.value})` });
      return options;
    }
  }
  options.push({ value: trimmed, label: `Custom model (${trimmed})` });
  return options;
}

export interface WorkspaceSetupPreferences {
  completed: boolean;
  dismissed: boolean;
  currentStep: number;
  defaultEgress: DefaultDataSharingMode;
  defaultSync: 'NEVER' | 'CIPHERTEXT_OPT_IN';
  autoNameNotesAndChats: boolean;
  onlyDeviceMode: boolean;
  preferredComposerMode: PreferredComposerMode;
  preferredCloudModel: string;
}

export type OnboardingThemeOption = 'system' | 'light' | 'dark';

export interface OnboardingStepMeta {
  readonly step: 1 | 2 | 3 | 4 | 5 | 6;
  readonly id: 'appearance' | 'ai-model' | 'privacy' | 'sync' | 'vault' | 'offline';
  readonly shortLabel: string;
  readonly title: string;
  readonly icon: UiIconName;
}

export const ONBOARDING_STEPS: readonly OnboardingStepMeta[] = [
  {
    step: 1,
    id: 'appearance',
    shortLabel: 'Appearance & AI Auto-Naming',
    title: 'Appearance & AI Auto-Naming',
    icon: 'info',
  },
  {
    step: 2,
    id: 'ai-model',
    shortLabel: 'AI Mode & Cloud Model',
    title: 'AI Mode & Firebase AI Logic Model',
    icon: 'chat',
  },
  {
    step: 3,
    id: 'privacy',
    shortLabel: 'Data Privacy & RAG Default',
    title: 'Data Privacy & RAG Sharing Default',
    icon: 'shield',
  },
  {
    step: 4,
    id: 'sync',
    shortLabel: 'Google Sign-In & Sync',
    title: 'Google Sign-In & Cloud Sync',
    icon: 'cloud',
  },
  {
    step: 5,
    id: 'vault',
    shortLabel: 'Protected Vault',
    title: 'Strongly Secure Protected Vault',
    icon: 'lock',
  },
  {
    step: 6,
    id: 'offline',
    shortLabel: 'Offline & On-Device AI',
    title: 'Offline App & On-Device AI Readiness',
    icon: 'refresh',
  },
] as const;

export interface ComposerModeChoiceMeta {
  readonly value: 'auto' | 'prefer-device' | 'prefer-cloud';
  readonly label: string;
  readonly description: string;
  readonly pillLabel: string;
  readonly pillTone: UiStatusTone;
}

export const SETUP_COMPOSER_MODE_OPTIONS: readonly ComposerModeChoiceMeta[] = [
  {
    value: 'auto',
    label: 'Auto',
    description:
      'Hybrid routing: uses Gemini Nano 4 on-device when available, with automatic direct Cloud AI fallback when Nano 4 is unavailable.',
    pillLabel: 'Recommended',
    pillTone: 'privacy',
  },
  {
    value: 'prefer-device',
    label: 'Device only',
    description: 'Prefers on-device inference and keeps prompts off Cloud AI unless overridden.',
    pillLabel: 'Local first',
    pillTone: 'privacy',
  },
  {
    value: 'prefer-cloud',
    label: 'Cloud',
    description: 'Routes eligible non-Vault prompts to Firebase AI Logic with your chosen Gemini model.',
    pillLabel: 'Firebase AI Logic',
    pillTone: 'cloud',
  },
] as const;

export interface DefaultSharingOptionMeta {
  readonly value: DefaultDataSharingMode;
  readonly label: string;
  readonly description: string;
  readonly pillLabel: string;
  readonly pillTone: UiStatusTone;
}

export const DEFAULT_DATA_SHARING_OPTIONS: readonly DefaultSharingOptionMeta[] = [
  {
    value: 'NEVER',
    label: 'Private — Device Only (NEVER)',
    description: 'Strictly private on this device — local RAG only and never shared with Cloud AI.',
    pillLabel: 'Device private',
    pillTone: 'privacy',
  },
  {
    value: 'CIPHERTEXT_ONLY',
    label: 'Encrypted Cloud Sync (CIPHERTEXT_ONLY)',
    description: 'End-to-end encrypted cloud sync + accessible to Cloud AI (not marked Device only).',
    pillLabel: 'Zero-knowledge sync',
    pillTone: 'vault',
  },
  {
    value: 'APPROVED_CLOUD',
    label: 'Allow Cloud AI RAG (APPROVED_CLOUD)',
    description:
      'Default: non-private notes/chats allowed for direct Cloud Gemini RAG answers; strongly private Vault secrets still NEVER go to cloud!',
    pillLabel: 'Recommended default',
    pillTone: 'cloud',
  },
] as const;

export const SETUP_PREFERENCES_STORAGE_KEY = 'vaultlens:setup-preferences:v1';

export const DEFAULT_SETUP_PREFERENCES: Readonly<WorkspaceSetupPreferences> = {
  completed: false,
  dismissed: false,
  currentStep: 1,
  defaultEgress: 'APPROVED_CLOUD',
  defaultSync: 'NEVER',
  autoNameNotesAndChats: true,
  onlyDeviceMode: false,
  preferredComposerMode: 'auto',
  preferredCloudModel: '',
};

const setupPreferenceListeners = new Set<() => void>();
let cachedRawPrefs: string | null | undefined;
let cachedParsedPrefs: WorkspaceSetupPreferences = { ...DEFAULT_SETUP_PREFERENCES };

function clampSetupStep(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(6, Math.max(1, Math.trunc(value)));
  }
  return 1;
}

export function isDefaultDataSharingMode(value: unknown): value is DefaultDataSharingMode {
  return value === 'NEVER' || value === 'CIPHERTEXT_ONLY' || value === 'APPROVED_CLOUD';
}

export function isPreferredComposerMode(value: unknown): value is PreferredComposerMode {
  return (
    value === 'auto' ||
    value === 'prefer-device' ||
    value === 'sanitize-cloud' ||
    value === 'prefer-cloud' ||
    value === 'cloud-only'
  );
}

export function isCloudComposerMode(mode: PreferredComposerMode): boolean {
  return mode === 'prefer-cloud' || mode === 'cloud-only';
}

function normalizePreferredCloudModel(value: unknown): string {
  if (typeof value !== 'string') {
    return DEFAULT_SETUP_PREFERENCES.preferredCloudModel;
  }
  return value.trim();
}

function isValidDefaultSync(value: unknown): value is 'NEVER' | 'CIPHERTEXT_OPT_IN' {
  return value === 'NEVER' || value === 'CIPHERTEXT_OPT_IN';
}

export function resolveDefaultSyncForEgress(
  egress: DefaultDataSharingMode,
  explicitSync?: 'NEVER' | 'CIPHERTEXT_OPT_IN' | undefined,
): 'NEVER' | 'CIPHERTEXT_OPT_IN' {
  if (egress === 'NEVER') {
    return 'NEVER';
  }
  if (explicitSync !== undefined) {
    return explicitSync;
  }
  return egress === 'CIPHERTEXT_ONLY' ? 'CIPHERTEXT_OPT_IN' : 'NEVER';
}

function parseSetupPreferencesJson(raw: string | null): WorkspaceSetupPreferences {
  if (!raw) {
    return { ...DEFAULT_SETUP_PREFERENCES };
  }
  const directMode = raw.trim();
  if (isDefaultDataSharingMode(directMode)) {
    return {
      ...DEFAULT_SETUP_PREFERENCES,
      defaultEgress: directMode,
      defaultSync: resolveDefaultSyncForEgress(directMode),
    };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ...DEFAULT_SETUP_PREFERENCES };
    }
    const record = parsed as Record<string, unknown>;
    const rawEgress = record.defaultEgress ?? record.defaultSharingMode ?? record.sharingMode;
    const defaultEgress = isDefaultDataSharingMode(rawEgress)
      ? rawEgress
      : DEFAULT_SETUP_PREFERENCES.defaultEgress;
    const rawSync = isValidDefaultSync(record.defaultSync) ? record.defaultSync : undefined;
    const defaultSync = resolveDefaultSyncForEgress(defaultEgress, rawSync);
    return {
      completed:
        typeof record.completed === 'boolean'
          ? record.completed
          : DEFAULT_SETUP_PREFERENCES.completed,
      dismissed:
        typeof record.dismissed === 'boolean'
          ? record.dismissed
          : DEFAULT_SETUP_PREFERENCES.dismissed,
      currentStep: clampSetupStep(record.currentStep),
      defaultEgress,
      defaultSync,
      autoNameNotesAndChats:
        typeof record.autoNameNotesAndChats === 'boolean'
          ? record.autoNameNotesAndChats
          : DEFAULT_SETUP_PREFERENCES.autoNameNotesAndChats,
      onlyDeviceMode:
        typeof record.onlyDeviceMode === 'boolean'
          ? record.onlyDeviceMode
          : DEFAULT_SETUP_PREFERENCES.onlyDeviceMode,
      preferredComposerMode: isPreferredComposerMode(record.preferredComposerMode)
        ? record.preferredComposerMode
        : DEFAULT_SETUP_PREFERENCES.preferredComposerMode,
      preferredCloudModel: normalizePreferredCloudModel(record.preferredCloudModel),
    };
  } catch {
    return { ...DEFAULT_SETUP_PREFERENCES };
  }
}

export function readSetupPreferences(): WorkspaceSetupPreferences {
  try {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    const raw = storage ? storage.getItem(SETUP_PREFERENCES_STORAGE_KEY) : null;
    if (raw === cachedRawPrefs) {
      return { ...cachedParsedPrefs };
    }
    const parsed = parseSetupPreferencesJson(raw);
    cachedRawPrefs = raw;
    cachedParsedPrefs = parsed;
    return { ...parsed };
  } catch {
    return { ...DEFAULT_SETUP_PREFERENCES };
  }
}

function readSetupPreferencesSnapshot(): WorkspaceSetupPreferences {
  try {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    const raw = storage ? storage.getItem(SETUP_PREFERENCES_STORAGE_KEY) : null;
    if (raw === cachedRawPrefs) {
      return cachedParsedPrefs;
    }
    const parsed = parseSetupPreferencesJson(raw);
    cachedRawPrefs = raw;
    cachedParsedPrefs = parsed;
    return cachedParsedPrefs;
  } catch {
    return DEFAULT_SETUP_PREFERENCES;
  }
}

export function writeSetupPreferences(
  patch: Partial<WorkspaceSetupPreferences>,
): WorkspaceSetupPreferences {
  const current = readSetupPreferences();
  const nextEgress =
    patch.defaultEgress !== undefined && isDefaultDataSharingMode(patch.defaultEgress)
      ? patch.defaultEgress
      : current.defaultEgress;
  const nextSync: 'NEVER' | 'CIPHERTEXT_OPT_IN' =
    nextEgress === 'NEVER'
      ? 'NEVER'
      : patch.defaultSync !== undefined && isValidDefaultSync(patch.defaultSync)
        ? patch.defaultSync
        : patch.defaultEgress !== undefined
          ? resolveDefaultSyncForEgress(nextEgress)
          : current.defaultSync;

  const next: WorkspaceSetupPreferences = {
    completed: patch.completed !== undefined ? Boolean(patch.completed) : current.completed,
    dismissed: patch.dismissed !== undefined ? Boolean(patch.dismissed) : current.dismissed,
    currentStep:
      patch.currentStep !== undefined ? clampSetupStep(patch.currentStep) : current.currentStep,
    defaultEgress: nextEgress,
    defaultSync: nextSync,
    autoNameNotesAndChats:
      patch.autoNameNotesAndChats !== undefined
        ? Boolean(patch.autoNameNotesAndChats)
        : current.autoNameNotesAndChats,
    onlyDeviceMode:
      patch.onlyDeviceMode !== undefined ? Boolean(patch.onlyDeviceMode) : current.onlyDeviceMode,
    preferredComposerMode:
      patch.preferredComposerMode !== undefined && isPreferredComposerMode(patch.preferredComposerMode)
        ? patch.preferredComposerMode
        : current.preferredComposerMode,
    preferredCloudModel:
      patch.preferredCloudModel !== undefined
        ? normalizePreferredCloudModel(patch.preferredCloudModel)
        : current.preferredCloudModel,
  };

  const serialized = JSON.stringify(next);
  cachedRawPrefs = serialized;
  cachedParsedPrefs = next;

  try {
    const storage = typeof globalThis !== 'undefined' ? globalThis.localStorage : undefined;
    storage?.setItem(SETUP_PREFERENCES_STORAGE_KEY, serialized);
  } catch {
    // Fallback cleanly when storage is unavailable or restricted
    cachedRawPrefs = undefined;
  }

  for (const listener of setupPreferenceListeners) {
    try {
      listener();
    } catch {
      // Ignore individual subscriber errors
    }
  }

  return { ...next };
}

export function subscribeSetupPreferences(listener: () => void): () => void {
  setupPreferenceListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === SETUP_PREFERENCES_STORAGE_KEY) {
      cachedRawPrefs = undefined;
      listener();
    }
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    setupPreferenceListeners.delete(listener);
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

export function useSetupPreferences(): WorkspaceSetupPreferences {
  return useSyncExternalStore(
    subscribeSetupPreferences,
    readSetupPreferencesSnapshot,
    () => DEFAULT_SETUP_PREFERENCES,
  );
}

function resolveWizardDeviceReadiness(
  explicit: DeviceReadiness | undefined,
  workspace: LocalWorkspace,
): DeviceReadiness {
  if (explicit) return explicit;
  const raw = workspace.deviceReadiness ?? workspace.aiState;
  switch (raw) {
    case 'unsupported':
      return { state: 'unavailable', reason: 'unsupported' };
    case 'downloadable':
      return { state: 'downloadable' };
    case 'downloading':
      return { state: 'downloading' };
    case 'ready':
      return { state: 'ready' };
    case 'error':
      return { state: 'error' };
    case 'unavailable':
    default:
      return { state: 'unavailable', reason: 'not-configured' };
  }
}

function readInitialDocumentTheme(): OnboardingThemeOption {
  if (typeof document === 'undefined') return 'system';
  const current = document.documentElement.dataset.theme;
  if (current === 'light' || current === 'dark') return current;
  return 'system';
}

function applyDocumentTheme(next: OnboardingThemeOption): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.colorScheme = next === 'system' ? 'light dark' : next;
  if (next === 'system') {
    delete root.dataset.theme;
  } else {
    root.dataset.theme = next;
  }
}

function describeConnectOutcome(
  outcome: 'selected' | 'cancelled' | 'collision' | 'unavailable',
  accountLabel: string | null,
): string {
  switch (outcome) {
    case 'selected':
      return accountLabel
        ? `Connected Google account (${accountLabel}). Encrypted sync tiers can be configured anytime in Settings → Account & sync.`
        : 'Connected Google account. Encrypted sync tiers can be configured anytime in Settings → Account & sync.';
    case 'cancelled':
      return 'Google sign-in cancelled. Your workspace remains local in Device Only mode.';
    case 'collision':
      return 'Another Google account is already bound to this local profile. Review Account & sync in Settings.';
    case 'unavailable':
      return 'Google sign-in is unavailable in this session. Your workspace remains local in Device Only mode.';
  }
}

export interface OnboardingWizardProps {
  workspace: LocalWorkspace;
  theme?: OnboardingThemeOption | undefined;
  onThemeChange?: ((next: OnboardingThemeOption) => void) | undefined;
  deviceReadiness?: DeviceReadiness | undefined;
  onPrepareModel?: (() => void) | undefined;
  onOpenVault?: (() => void) | undefined;
  onComplete?: ((prefs: WorkspaceSetupPreferences) => void) | undefined;
  onDismiss?: ((prefs: WorkspaceSetupPreferences) => void) | undefined;
  onClose?: (() => void) | undefined;
  presentation?: 'dialog' | 'inline' | undefined;
  open?: boolean | undefined;
  collapsible?: boolean | undefined;
  defaultCollapsed?: boolean | undefined;
  mode?: 'welcome' | 'settings' | undefined;
  className?: string | undefined;
}

function OnboardingWizardInner({
  workspace,
  theme: controlledTheme,
  onThemeChange,
  deviceReadiness,
  onPrepareModel,
  onOpenVault,
  onComplete,
  onDismiss,
  onClose,
  embeddedInDialog = false,
  collapsible = false,
  defaultCollapsed = false,
  mode = 'welcome',
  className,
}: OnboardingWizardProps & { embeddedInDialog?: boolean }) {
  const baseId = useId();
  const prefs = useSetupPreferences();
  const activeStep = clampSetupStep(prefs.currentStep) as 1 | 2 | 3 | 4 | 5 | 6;

  const [collapsed, setCollapsed] = useState<boolean>(defaultCollapsed);
  const [uncontrolledTheme, setUncontrolledTheme] =
    useState<OnboardingThemeOption>(readInitialDocumentTheme);
  const currentTheme = controlledTheme ?? uncontrolledTheme;

  const [draftAutoName, setDraftAutoName] = useState<boolean>(prefs.autoNameNotesAndChats);
  const [draftOnlyDeviceMode, setDraftOnlyDeviceMode] = useState<boolean>(prefs.onlyDeviceMode);
  const [draftComposerMode, setDraftComposerMode] = useState<PreferredComposerMode>(
    prefs.preferredComposerMode,
  );
  const [draftCloudModel, setDraftCloudModel] = useState<string>(prefs.preferredCloudModel);
  const [draftEgress, setDraftEgress] = useState<DefaultDataSharingMode>(prefs.defaultEgress);
  const [syncBusy, setSyncBusy] = useState<boolean>(false);
  const [syncMessage, setSyncMessage] = useState<string>('');
  const [vaultMessage, setVaultMessage] = useState<string>('');
  const [, bumpSyncTick] = useState<number>(0);

  const [prepareStatus, setPrepareStatus] = useState<'idle' | 'downloading' | 'error'>('idle');
  const [prepareProgress, setPrepareProgress] = useState<number | undefined>(undefined);
  const prepareAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setDraftAutoName(prefs.autoNameNotesAndChats);
  }, [prefs.autoNameNotesAndChats]);

  useEffect(() => {
    setDraftOnlyDeviceMode(prefs.onlyDeviceMode);
  }, [prefs.onlyDeviceMode]);

  useEffect(() => {
    setDraftComposerMode(prefs.preferredComposerMode);
  }, [prefs.preferredComposerMode]);

  useEffect(() => {
    setDraftCloudModel(prefs.preferredCloudModel);
  }, [prefs.preferredCloudModel]);

  useEffect(() => {
    setDraftEgress(prefs.defaultEgress);
  }, [prefs.defaultEgress]);

  useEffect(() => {
    if (typeof workspace.syncSubscribe !== 'function') return;
    return workspace.syncSubscribe(() => {
      bumpSyncTick(n => n + 1);
    });
  }, [workspace]);

  useEffect(() => {
    return () => {
      prepareAbortRef.current?.abort();
      prepareAbortRef.current = null;
    };
  }, []);

  const handleSelectTheme = useCallback(
    (nextTheme: OnboardingThemeOption) => {
      if (onThemeChange) {
        onThemeChange(nextTheme);
      } else {
        setUncontrolledTheme(nextTheme);
        applyDocumentTheme(nextTheme);
      }
    },
    [onThemeChange],
  );

  const goToStep = useCallback((step: number) => {
    setSyncBusy(false);
    setSyncMessage('');
    setVaultMessage('');
    writeSetupPreferences({ currentStep: clampSetupStep(step) });
  }, []);

  const handleBack = useCallback(() => {
    if (activeStep <= 1) return;
    goToStep(activeStep - 1);
  }, [activeStep, goToStep]);

  const handleSkipStep = useCallback(() => {
    setSyncBusy(false);
    setSyncMessage('');
    setVaultMessage('');
    if (activeStep === 1) {
      setDraftAutoName(prefs.autoNameNotesAndChats);
    } else if (activeStep === 2) {
      setDraftOnlyDeviceMode(prefs.onlyDeviceMode);
      setDraftComposerMode(prefs.preferredComposerMode);
      setDraftCloudModel(prefs.preferredCloudModel);
    } else if (activeStep === 3) {
      setDraftEgress(prefs.defaultEgress);
    }
    if (activeStep < 6) {
      writeSetupPreferences({ currentStep: activeStep + 1 });
    } else {
      const next = writeSetupPreferences({
        dismissed: true,
        currentStep: 6,
      });
      onDismiss?.(next);
      onClose?.();
    }
  }, [
    activeStep,
    onClose,
    onDismiss,
    prefs.autoNameNotesAndChats,
    prefs.defaultEgress,
    prefs.onlyDeviceMode,
    prefs.preferredCloudModel,
    prefs.preferredComposerMode,
  ]);

  const baseReadiness = resolveWizardDeviceReadiness(deviceReadiness, workspace);
  const effectiveDeviceReadiness: DeviceReadiness =
    prepareStatus === 'downloading'
      ? { state: 'downloading', progress: prepareProgress }
      : prepareStatus === 'error'
        ? { state: 'error' }
        : baseReadiness;
  const hasNano4 =
    Boolean(workspace?.deviceSupported) &&
    !(
      effectiveDeviceReadiness.state === 'unavailable' &&
      effectiveDeviceReadiness.reason === 'unsupported'
    );
  const effectiveOnlyDeviceMode = hasNano4 ? draftOnlyDeviceMode : false;
  const effectiveComposerMode: PreferredComposerMode =
    !hasNano4 && draftComposerMode === 'prefer-device' ? 'auto' : draftComposerMode;

  const handleSaveAndContinue = useCallback(() => {
    setSyncBusy(false);
    setSyncMessage('');
    setVaultMessage('');
    if (activeStep === 1) {
      writeSetupPreferences({
        autoNameNotesAndChats: draftAutoName,
        currentStep: 2,
      });
      return;
    }
    if (activeStep === 2) {
      writeSetupPreferences({
        onlyDeviceMode: effectiveOnlyDeviceMode,
        preferredComposerMode: effectiveComposerMode,
        preferredCloudModel: draftCloudModel,
        currentStep: 3,
      });
      return;
    }
    if (activeStep === 3) {
      writeSetupPreferences({
        defaultEgress: draftEgress,
        defaultSync: resolveDefaultSyncForEgress(draftEgress),
        currentStep: 4,
      });
      return;
    }
    if (activeStep < 6) {
      writeSetupPreferences({ currentStep: activeStep + 1 });
      return;
    }
    const next = writeSetupPreferences({
      completed: true,
      dismissed: false,
      currentStep: 6,
      autoNameNotesAndChats: draftAutoName,
      onlyDeviceMode: effectiveOnlyDeviceMode,
      preferredComposerMode: effectiveComposerMode,
      preferredCloudModel: draftCloudModel,
      defaultEgress: draftEgress,
      defaultSync: resolveDefaultSyncForEgress(draftEgress),
    });
    onComplete?.(next);
    onClose?.();
  }, [
    activeStep,
    draftAutoName,
    draftCloudModel,
    draftEgress,
    effectiveComposerMode,
    effectiveOnlyDeviceMode,
    onClose,
    onComplete,
  ]);

  const handleSkipAll = useCallback(() => {
    setSyncBusy(false);
    const next = writeSetupPreferences({
      dismissed: true,
      currentStep: activeStep,
    });
    onDismiss?.(next);
    onClose?.();
  }, [activeStep, onClose, onDismiss]);

  const handleConnectGoogle = useCallback(async () => {
    if (syncBusy || !workspace.syncEnabled || typeof workspace.connectSync !== 'function') {
      return;
    }
    setSyncBusy(true);
    setSyncMessage('');
    try {
      const outcome = await Promise.resolve(workspace.connectSync(true));
      setSyncMessage(describeConnectOutcome(outcome, workspace.syncAccountLabel ?? null));
    } catch {
      setSyncMessage(
        'Could not connect Google account right now. Your workspace remains safe in Device Only mode.',
      );
    } finally {
      setSyncBusy(false);
    }
  }, [syncBusy, workspace]);

  const handleOpenVault = useCallback(() => {
    if (onOpenVault) {
      onOpenVault();
      setVaultMessage('Opening Vault setup…');
    } else {
      setVaultMessage(
        'Select Vault in the workspace navigation rail anytime to create your independent Vault passphrase.',
      );
    }
  }, [onOpenVault]);

  const handlePrepareDeviceModel =
    onPrepareModel ??
    (typeof workspace.prepareAI === 'function'
      ? () => {
          if (prepareAbortRef.current) return;
          const controller = new AbortController();
          prepareAbortRef.current = controller;
          setPrepareStatus('downloading');
          setPrepareProgress(0);
          void workspace
            .prepareAI(controller.signal, value => {
              if (!controller.signal.aborted && prepareAbortRef.current === controller) {
                setPrepareProgress(value);
              }
            })
            .then(() => {
              if (!controller.signal.aborted && prepareAbortRef.current === controller) {
                setPrepareStatus('idle');
                setPrepareProgress(undefined);
              }
            })
            .catch(() => {
              if (!controller.signal.aborted && prepareAbortRef.current === controller) {
                setPrepareStatus('error');
                setPrepareProgress(undefined);
              }
            })
            .finally(() => {
              if (prepareAbortRef.current === controller) {
                prepareAbortRef.current = null;
              }
            });
        }
      : undefined);

  const stepMeta = ONBOARDING_STEPS[activeStep - 1] ?? ONBOARDING_STEPS[0]!;
  const syncEnabled = Boolean(workspace.syncEnabled);
  const syncSelected = Boolean(workspace.syncSelected);
  const syncAccountLabel = workspace.syncAccountLabel ?? null;
  const wrapperClass = [
    embeddedInDialog ? 'vl-onboarding vl-onboarding--in-dialog' : 'vl-card vl-onboarding',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const bodyId = `${baseId}-wizard-body`;
  const showWizardCloudModel =
    !effectiveOnlyDeviceMode &&
    (isCloudComposerMode(effectiveComposerMode) || effectiveComposerMode === 'auto');
  const wizardCloudModelOptions = buildPrimaryCloudModelSelectOptions(draftCloudModel);

  return (
    <section
      aria-label="First-time quick setup"
      className={wrapperClass}
      data-setup-mode={mode}
      data-setup-presentation={embeddedInDialog ? 'dialog' : 'inline'}
      data-current-step={activeStep}
    >
      <div className="vl-onboarding__header">
        <div className="vl-onboarding__title-group">
          <div className="vl-onboarding__title-row">
            {!embeddedInDialog ? (
              <h2 className="vl-heading-section">First-Time Quick Setup</h2>
            ) : null}
            <UiStatusPill
              label={`Step ${activeStep} of 6`}
              tone="privacy"
              icon={stepMeta.icon}
            />
          </div>
          {!embeddedInDialog ? (
            <p className="vl-onboarding__subtitle">
              Configure essentials in six optional steps—skip any step or revisit anytime in Settings.
            </p>
          ) : null}
        </div>

        <div className="vl-onboarding__header-actions">
          {collapsible && !embeddedInDialog ? (
            <UiButton
              variant="ghost"
              icon="chevron"
              iconDirection={collapsed ? 'down' : 'up'}
              aria-expanded={!collapsed}
              aria-controls={bodyId}
              onClick={() => setCollapsed(prev => !prev)}
            >
              {collapsed ? 'Expand setup' : 'Minimize'}
            </UiButton>
          ) : null}
          <UiButton variant="ghost" onClick={handleSkipAll}>
            Skip all for now
          </UiButton>
          {!embeddedInDialog ? (
            <UiButton
              variant="icon"
              icon="close"
              aria-label="Close setup"
              onClick={handleSkipAll}
            />
          ) : null}
        </div>
      </div>

      {!collapsed || embeddedInDialog ? (
        <div id={bodyId} className="vl-onboarding__body">
          <div
            className="vl-onboarding__steps"
            role="group"
            aria-label="Quick setup steps"
          >
            {ONBOARDING_STEPS.map(item => {
              const isCurrent = item.step === activeStep;
              const isPast = item.step < activeStep;
              const pillClasses = [
                'vl-onboarding__step-pill',
                isCurrent ? 'vl-onboarding__step-pill--active' : '',
                isPast ? 'vl-onboarding__step-pill--done' : '',
              ]
                .filter(Boolean)
                .join(' ');
              return (
                <button
                  key={item.step}
                  type="button"
                  className={pillClasses}
                  aria-current={isCurrent ? 'step' : undefined}
                  aria-label={`Step ${item.step}: ${item.shortLabel}`}
                  onClick={() => goToStep(item.step)}
                >
                  <span className="vl-onboarding__step-num">{item.step}</span>
                  <span className="vl-onboarding__step-label">{item.shortLabel}</span>
                </button>
              );
            })}
          </div>

          <div className="vl-onboarding__step-card">
            <div className="vl-onboarding__step-header">
              <span className="vl-onboarding__step-badge" aria-hidden="true">
                <UiIcon name={stepMeta.icon} size={18} />
              </span>
              <h3 className="vl-heading-card">
                {stepMeta.step}. {stepMeta.title}
              </h3>
            </div>

            {activeStep === 1 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Pick how VaultLens looks on this device and whether AI automatically names new
                  chats and notes after your first prompt or save.
                </p>

                <div
                  className="vl-onboarding__theme-grid"
                  role="group"
                  aria-label="Workspace theme"
                >
                  {(
                    [
                      { value: 'system', label: 'System', hint: 'Match OS light/dark setting' },
                      { value: 'light', label: 'Light', hint: 'Crisp daylight palette' },
                      { value: 'dark', label: 'Dark', hint: 'Low-glare dark palette' },
                    ] as const
                  ).map(opt => {
                    const selected = currentTheme === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        className={
                          selected
                            ? 'vl-onboarding__theme-btn vl-onboarding__theme-btn--selected'
                            : 'vl-onboarding__theme-btn'
                        }
                        aria-pressed={selected}
                        onClick={() => handleSelectTheme(opt.value)}
                      >
                        <span className="vl-onboarding__theme-label">{opt.label}</span>
                        <span className="vl-onboarding__theme-hint">{opt.hint}</span>
                      </button>
                    );
                  })}
                </div>

                <UiSwitch
                  label="Auto-name chats and notes with AI"
                  description="Generate concise titles automatically after your first prompt or save instead of generic untitled names."
                  checked={draftAutoName}
                  onCheckedChange={setDraftAutoName}
                />
              </div>
            )}

            {activeStep === 2 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Choose whether VaultLens stays strictly on-device or can route eligible prompts to
                  Firebase AI Logic Cloud models.
                </p>

                <UiSwitch
                  label="Only Device mode"
                  description={
                    hasNano4
                      ? 'Stay strictly on-device. When enabled, Cloud AI modes and Cloud model selection are hidden everywhere in the workspace.'
                      : 'Unavailable on this device — Gemini Nano 4 is not supported by this browser/device. Auto mode automatically uses Firebase AI Logic Cloud.'
                  }
                  disabled={!hasNano4}
                  checked={hasNano4 ? draftOnlyDeviceMode : false}
                  onCheckedChange={checked => {
                    if (!hasNano4) return;
                    setDraftOnlyDeviceMode(checked);
                  }}
                />

                {effectiveOnlyDeviceMode ? (
                  <div className="vl-onboarding__status-row">
                    <UiStatusPill
                      label="Strict Only Device Mode active · Cloud AI hidden"
                      tone="privacy"
                      icon="shield"
                    />
                  </div>
                ) : (
                  <>
                    <div
                      className="vl-onboarding__choice-list"
                      role="radiogroup"
                      aria-label="Default AI routing mode"
                    >
                      {SETUP_COMPOSER_MODE_OPTIONS.map(option => {
                        const optionDisabled = option.value === 'prefer-device' && !hasNano4;
                        const checked =
                          !optionDisabled &&
                          (option.value === 'prefer-cloud'
                            ? isCloudComposerMode(effectiveComposerMode)
                            : effectiveComposerMode === option.value);
                        const radioId = `${baseId}-composer-${option.value}`;
                        return (
                          <div
                            key={option.value}
                            className={
                              checked
                                ? 'vl-onboarding__choice-group vl-onboarding__choice-group--selected'
                                : 'vl-onboarding__choice-group'
                            }
                            style={optionDisabled ? { opacity: 0.62 } : undefined}
                          >
                            <label
                              htmlFor={radioId}
                              aria-disabled={optionDisabled || undefined}
                              className={
                                checked
                                  ? 'vl-onboarding__choice vl-onboarding__choice--selected'
                                  : 'vl-onboarding__choice'
                              }
                              style={optionDisabled ? { cursor: 'not-allowed' } : undefined}
                            >
                              <input
                                id={radioId}
                                type="radio"
                                name={`${baseId}-preferred-composer-mode`}
                                value={option.value}
                                checked={checked}
                                disabled={optionDisabled}
                                onChange={() => {
                                  if (optionDisabled) return;
                                  setDraftComposerMode(option.value);
                                }}
                                className="vl-onboarding__choice-radio"
                              />
                              <span className="vl-onboarding__choice-body">
                                <span className="vl-onboarding__choice-top">
                                  <span className="vl-onboarding__choice-title">{option.label}</span>
                                  <UiStatusPill
                                    label={optionDisabled ? 'No Nano 4 on device' : option.pillLabel}
                                    tone={optionDisabled ? 'neutral' : option.pillTone}
                                  />
                                </span>
                                <span className="vl-onboarding__choice-desc">
                                  {optionDisabled
                                    ? 'Unavailable on this device — Gemini Nano 4 is not supported by this browser/device.'
                                    : option.description}
                                </span>
                              </span>
                            </label>
                          </div>
                        );
                      })}
                    </div>

                    {showWizardCloudModel ? (
                      <div className="vl-onboarding__nested-field">
                        <UiSelect
                          label="Firebase AI Logic Cloud model"
                          value={draftCloudModel}
                          helperText="Choose which Gemini model Firebase AI Logic uses for Cloud routing and Auto fallback."
                          onChange={event => setDraftCloudModel(event.target.value)}
                          options={wizardCloudModelOptions}
                        />
                      </div>
                    ) : null}
                  </>
                )}
              </div>
            )}

            {activeStep === 3 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Choose how newly saved non-Vault notes and chats behave by default for RAG and
                  sync. You can still override any individual record later.
                </p>

                <div
                  className="vl-onboarding__choice-list"
                  role="radiogroup"
                  aria-label="Default data sharing for new notes and chats"
                >
                  {DEFAULT_DATA_SHARING_OPTIONS.map(option => {
                    const checked = draftEgress === option.value;
                    const radioId = `${baseId}-egress-${option.value}`;
                    return (
                      <label
                        key={option.value}
                        htmlFor={radioId}
                        className={
                          checked
                            ? 'vl-onboarding__choice vl-onboarding__choice--selected'
                            : 'vl-onboarding__choice'
                        }
                      >
                        <input
                          id={radioId}
                          type="radio"
                          name={`${baseId}-default-egress`}
                          value={option.value}
                          checked={checked}
                          onChange={() => setDraftEgress(option.value)}
                          className="vl-onboarding__choice-radio"
                        />
                        <span className="vl-onboarding__choice-body">
                          <span className="vl-onboarding__choice-top">
                            <span className="vl-onboarding__choice-title">{option.label}</span>
                            <UiStatusPill label={option.pillLabel} tone={option.pillTone} />
                          </span>
                          <span className="vl-onboarding__choice-desc">{option.description}</span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            {activeStep === 4 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Optionally link your Google account for end-to-end encrypted backup and cross-device
                  sync, or skip to keep everything strictly on this device.
                </p>

                <div className="vl-onboarding__status-row">
                  <UiStatusPill
                    label={
                      syncSelected
                        ? syncAccountLabel
                          ? `Connected: ${syncAccountLabel}`
                          : 'Google account connected'
                        : syncEnabled
                          ? 'Not connected · Local only'
                          : 'Cloud sync not configured'
                    }
                    tone={syncSelected ? 'cloud' : 'privacy'}
                    icon={syncSelected ? 'cloud' : 'shield'}
                  />
                </div>

                {!syncEnabled ? (
                  <p className="vl-text-meta">
                    Firebase Cloud Sync is not configured in this build. Your notes, documents, and
                    Vault remain safely stored on this device.
                  </p>
                ) : null}

                <div className="vl-onboarding__inline-actions">
                  <UiButton
                    variant="primary"
                    icon="cloud"
                    busy={syncBusy}
                    disabled={
                      syncBusy || !syncEnabled || typeof workspace.connectSync !== 'function'
                    }
                    onClick={() => void handleConnectGoogle()}
                  >
                    {syncSelected ? 'Switch Google account' : 'Sign in with Google'}
                  </UiButton>
                  <UiButton variant="outline" onClick={handleSkipStep}>
                    Skip — stay local
                  </UiButton>
                </div>

                {syncMessage ? (
                  <p role="status" className="vl-text-meta">
                    {syncMessage}
                  </p>
                ) : null}
              </div>
            )}

            {activeStep === 5 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Sensitive passwords, recovery keys, API tokens, and private notes belong in the{' '}
                  <strong>Protected Vault</strong>—secured by an independent passphrase-derived
                  AES-256-GCM lock with full <strong>Local AI RAG access when unlocked</strong> and{' '}
                  <strong>zero unapproved Cloud access</strong>.
                </p>

                <ul className="vl-onboarding__feature-list">
                  <li>
                    Local AI RAG when unlocked: search and ask your local AI about Vault items
                    without data ever leaving your device.
                  </li>
                  <li>
                    Zero unapproved Cloud access: Vault secrets are never sent to cloud models or
                    remote RAG.
                  </li>
                  <li>Independent lock: Vault stays locked even while normal notes are open.</li>
                </ul>

                <div className="vl-onboarding__inline-actions">
                  <UiButton variant="secondary" icon="lock" onClick={handleOpenVault}>
                    Set up Vault passphrase
                  </UiButton>
                </div>

                {vaultMessage ? (
                  <p role="status" className="vl-text-meta">
                    {vaultMessage}
                  </p>
                ) : null}
              </div>
            )}

            {activeStep === 6 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Prepare the static offline shell or local on-device model if supported, or start
                  immediately—
                  {effectiveOnlyDeviceMode
                    ? 'Only Device mode is active, keeping all AI, notes, search, Vault, and spreadsheet math strictly on this device.'
                    : workspace.cloudAIAvailable
                      ? 'Cloud AI is ready whenever approved, while local notes, search, Vault, and spreadsheet math work offline right away.'
                      : 'local notes, search, Vault, and spreadsheet math work offline right away.'}
                </p>

                <div className="vl-onboarding__readiness-stack">
                  <DeviceStatus
                    readiness={effectiveDeviceReadiness}
                    deviceOnly={
                      effectiveOnlyDeviceMode ||
                      (workspace.strictState !== 'ONLINE_ALLOWED' && !workspace.aiAvailable)
                    }
                    onPrepare={handlePrepareDeviceModel}
                    compact
                  />
                  <OfflineSetup workspace={workspace} compact />
                </div>
              </div>
            )}
          </div>

          <div className="vl-onboarding__footer">
            <div className="vl-onboarding__footer-left">
              <UiButton variant="outline" disabled={activeStep === 1} onClick={handleBack}>
                Back
              </UiButton>
            </div>
            <div className="vl-onboarding__footer-right">
              <UiButton variant="outline" onClick={handleSkipStep}>
                Skip step
              </UiButton>
              <UiButton
                variant="primary"
                icon={activeStep === 6 ? 'check' : undefined}
                onClick={handleSaveAndContinue}
              >
                {activeStep === 6 ? 'Finish setup' : 'Save & continue'}
              </UiButton>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}

export function OnboardingWizard({
  presentation = 'inline',
  open,
  onClose,
  onDismiss,
  onComplete,
  ...rest
}: OnboardingWizardProps) {
  const prefs = useSetupPreferences();

  if (presentation === 'dialog') {
    const isOpen = open ?? true;
    const handleDialogClose = () => {
      const next = writeSetupPreferences({
        dismissed: true,
        currentStep: clampSetupStep(prefs.currentStep),
      });
      onDismiss?.(next);
      onClose?.();
    };
    return (
      <UiDialog
        open={isOpen}
        onClose={handleDialogClose}
        title="First-Time Quick Setup"
        description="Configure essentials in six optional steps—skip any step or revisit anytime in Settings."
        size="wide"
        closeLabel="Skip all for now"
        className="vl-onboarding-dialog"
      >
        <OnboardingWizardInner
          {...rest}
          embeddedInDialog
          onComplete={next => {
            onComplete?.(next);
            onClose?.();
          }}
          onDismiss={next => {
            onDismiss?.(next);
            onClose?.();
          }}
        />
      </UiDialog>
    );
  }

  if (open === false) {
    return null;
  }

  return (
    <OnboardingWizardInner
      {...rest}
      onComplete={onComplete}
      onDismiss={onDismiss}
      onClose={onClose}
    />
  );
}

export interface FirstTimeSetupModalProps extends Omit<OnboardingWizardProps, 'presentation'> {}

export function FirstTimeSetupModal({
  open,
  onClose,
  onComplete,
  onDismiss,
  ...rest
}: FirstTimeSetupModalProps) {
  const prefs = useSetupPreferences();
  const isOpen = open ?? (!prefs.completed && !prefs.dismissed);

  const handleDialogClose = () => {
    const next = writeSetupPreferences({
      dismissed: true,
      currentStep: clampSetupStep(prefs.currentStep),
    });
    onDismiss?.(next);
    onClose?.();
  };

  return (
    <UiDialog
      open={isOpen}
      onClose={handleDialogClose}
      title="First-Time Quick Setup"
      description="Configure essentials in six optional steps—skip any step or revisit anytime in Settings."
      size="wide"
      closeLabel="Skip all for now"
      className="vl-onboarding-dialog"
    >
      <OnboardingWizardInner
        {...rest}
        embeddedInDialog
        onComplete={next => {
          onComplete?.(next);
          onClose?.();
        }}
        onDismiss={next => {
          onDismiss?.(next);
          onClose?.();
        }}
      />
    </UiDialog>
  );
}
