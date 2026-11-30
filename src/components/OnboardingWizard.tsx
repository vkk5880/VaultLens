import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { DeviceStatus, type DeviceReadiness } from './DeviceStatus';
import { OfflineSetup } from './OfflineSetup';
import { UiButton, UiIcon, type UiIconName } from './UiButton';
import { UiStatusPill, UiSwitch, type UiStatusTone } from './UiStatus';
import './settings.css';

export type DefaultDataSharingMode = 'NEVER' | 'CIPHERTEXT_ONLY' | 'APPROVED_CLOUD';

export interface WorkspaceSetupPreferences {
  completed: boolean;
  dismissed: boolean;
  currentStep: number;
  defaultEgress: DefaultDataSharingMode;
  defaultSync: 'NEVER' | 'CIPHERTEXT_OPT_IN';
  autoNameNotesAndChats: boolean;
}

export type OnboardingThemeOption = 'system' | 'light' | 'dark';

export interface OnboardingStepMeta {
  readonly step: 1 | 2 | 3 | 4 | 5;
  readonly id: 'appearance' | 'privacy' | 'sync' | 'vault' | 'offline';
  readonly shortLabel: string;
  readonly title: string;
  readonly icon: UiIconName;
}

export const ONBOARDING_STEPS: readonly OnboardingStepMeta[] = [
  {
    step: 1,
    id: 'appearance',
    shortLabel: 'Appearance & Workspace',
    title: 'Appearance & Workspace',
    icon: 'info',
  },
  {
    step: 2,
    id: 'privacy',
    shortLabel: 'AI & Data Privacy Default',
    title: 'AI & Data Privacy Default',
    icon: 'shield',
  },
  {
    step: 3,
    id: 'sync',
    shortLabel: 'Google Account & Cloud Sync',
    title: 'Google Account & Cloud Sync',
    icon: 'cloud',
  },
  {
    step: 4,
    id: 'vault',
    shortLabel: 'Strongly Secure Vault',
    title: 'Strongly Secure Vault',
    icon: 'lock',
  },
  {
    step: 5,
    id: 'offline',
    shortLabel: 'Offline App & On-Device AI',
    title: 'Offline App & On-Device AI',
    icon: 'refresh',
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
    description: 'Default: local RAG only; never shared with Cloud AI.',
    pillLabel: 'Recommended default',
    pillTone: 'privacy',
  },
  {
    value: 'CIPHERTEXT_ONLY',
    label: 'Encrypted Cloud Sync (CIPHERTEXT_ONLY)',
    description: 'End-to-end encrypted sync when signed in; never readable by Cloud AI.',
    pillLabel: 'Zero-knowledge sync',
    pillTone: 'vault',
  },
  {
    value: 'APPROVED_CLOUD',
    label: 'Allow Cloud AI RAG (APPROVED_CLOUD)',
    description:
      'Non-private notes/chats allowed for direct Cloud Gemini RAG answers; strongly private Vault secrets still NEVER go to cloud!',
    pillLabel: 'Cloud RAG eligible',
    pillTone: 'cloud',
  },
] as const;

export const SETUP_PREFERENCES_STORAGE_KEY = 'vaultlens:setup-preferences:v1';

export const DEFAULT_SETUP_PREFERENCES: Readonly<WorkspaceSetupPreferences> = {
  completed: false,
  dismissed: false,
  currentStep: 1,
  defaultEgress: 'NEVER',
  defaultSync: 'NEVER',
  autoNameNotesAndChats: true,
};

const setupPreferenceListeners = new Set<() => void>();
let cachedRawPrefs: string | null | undefined;
let cachedParsedPrefs: WorkspaceSetupPreferences = { ...DEFAULT_SETUP_PREFERENCES };

function clampSetupStep(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.min(5, Math.max(1, Math.trunc(value)));
  }
  return 1;
}

export function isDefaultDataSharingMode(value: unknown): value is DefaultDataSharingMode {
  return value === 'NEVER' || value === 'CIPHERTEXT_ONLY' || value === 'APPROVED_CLOUD';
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
  collapsible?: boolean | undefined;
  defaultCollapsed?: boolean | undefined;
  mode?: 'welcome' | 'settings' | undefined;
  className?: string | undefined;
}

export function OnboardingWizard({
  workspace,
  theme: controlledTheme,
  onThemeChange,
  deviceReadiness,
  onPrepareModel,
  onOpenVault,
  onComplete,
  onDismiss,
  collapsible = false,
  defaultCollapsed = false,
  mode = 'welcome',
  className,
}: OnboardingWizardProps) {
  const baseId = useId();
  const prefs = useSetupPreferences();
  const activeStep = clampSetupStep(prefs.currentStep) as 1 | 2 | 3 | 4 | 5;

  const [collapsed, setCollapsed] = useState<boolean>(defaultCollapsed);
  const [uncontrolledTheme, setUncontrolledTheme] =
    useState<OnboardingThemeOption>(readInitialDocumentTheme);
  const currentTheme = controlledTheme ?? uncontrolledTheme;

  const [draftAutoName, setDraftAutoName] = useState<boolean>(prefs.autoNameNotesAndChats);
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
    setSyncMessage('');
    setVaultMessage('');
    writeSetupPreferences({ currentStep: clampSetupStep(step) });
  }, []);

  const handleBack = useCallback(() => {
    if (activeStep <= 1) return;
    goToStep(activeStep - 1);
  }, [activeStep, goToStep]);

  const handleSkipStep = useCallback(() => {
    setSyncMessage('');
    setVaultMessage('');
    if (activeStep === 1) {
      setDraftAutoName(prefs.autoNameNotesAndChats);
    } else if (activeStep === 2) {
      setDraftEgress(prefs.defaultEgress);
    }
    if (activeStep < 5) {
      writeSetupPreferences({ currentStep: activeStep + 1 });
    } else {
      const next = writeSetupPreferences({
        completed: true,
        dismissed: false,
        currentStep: 5,
      });
      onComplete?.(next);
    }
  }, [activeStep, onComplete, prefs.autoNameNotesAndChats, prefs.defaultEgress]);

  const handleSaveAndContinue = useCallback(() => {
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
        defaultEgress: draftEgress,
        defaultSync: resolveDefaultSyncForEgress(draftEgress),
        currentStep: 3,
      });
      return;
    }
    if (activeStep < 5) {
      writeSetupPreferences({ currentStep: activeStep + 1 });
      return;
    }
    const next = writeSetupPreferences({
      completed: true,
      dismissed: false,
      currentStep: 5,
      autoNameNotesAndChats: draftAutoName,
      defaultEgress: draftEgress,
      defaultSync: resolveDefaultSyncForEgress(draftEgress),
    });
    onComplete?.(next);
  }, [activeStep, draftAutoName, draftEgress, onComplete]);

  const handleSkipAll = useCallback(() => {
    const next = writeSetupPreferences({
      dismissed: true,
      currentStep: activeStep,
    });
    onDismiss?.(next);
  }, [activeStep, onDismiss]);

  const handleConnectGoogle = useCallback(async () => {
    if (syncBusy || !workspace.syncEnabled || typeof workspace.connectSync !== 'function') {
      return;
    }
    setSyncBusy(true);
    setSyncMessage('');
    try {
      const outcome = await workspace.connectSync(true);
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

  const baseReadiness = resolveWizardDeviceReadiness(deviceReadiness, workspace);
  const effectiveDeviceReadiness: DeviceReadiness =
    prepareStatus === 'downloading'
      ? { state: 'downloading', progress: prepareProgress }
      : prepareStatus === 'error'
        ? { state: 'error' }
        : baseReadiness;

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
  const wrapperClass = ['vl-card', 'vl-onboarding', className ?? ''].filter(Boolean).join(' ');
  const bodyId = `${baseId}-wizard-body`;

  return (
    <section
      aria-label="First-time quick setup"
      className={wrapperClass}
      data-setup-mode={mode}
      data-current-step={activeStep}
    >
      <div className="vl-onboarding__header">
        <div className="vl-onboarding__title-group">
          <div className="vl-onboarding__title-row">
            <h2 className="vl-heading-section">First-Time Quick Setup</h2>
            <UiStatusPill
              label={`Step ${activeStep} of 5`}
              tone="privacy"
              icon={stepMeta.icon}
            />
          </div>
          <p className="vl-onboarding__subtitle">
            Configure essentials in five optional steps—skip any step or revisit anytime in Settings.
          </p>
        </div>

        <div className="vl-onboarding__header-actions">
          {collapsible ? (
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
            Skip setup for now
          </UiButton>
        </div>
      </div>

      {!collapsed ? (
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
                  Pick how VaultLens looks on this device and whether AI helps name new threads and
                  notes automatically.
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
                  description="Generate concise titles locally or via approved AI instead of generic untitled names."
                  checked={draftAutoName}
                  onCheckedChange={setDraftAutoName}
                />
              </div>
            )}

            {activeStep === 2 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Choose how newly saved non-Vault notes and chats behave by default. You can still
                  override any individual record later.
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

            {activeStep === 3 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Optionally link your Google account for end-to-end encrypted backup and cross-device
                  sync, or keep everything strictly on this device.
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
                    {syncSelected ? 'Switch Google account' : 'Connect Google account'}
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

            {activeStep === 4 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Sensitive passwords, recovery keys, API tokens, and private notes belong in the{' '}
                  <strong>Encrypted Vault</strong>—protected by an independent passphrase-derived
                  AES-256-GCM lock with <strong>zero cloud model access</strong>.
                </p>

                <ul className="vl-onboarding__feature-list">
                  <li>Zero Cloud AI access: Vault secrets are never sent to cloud models or RAG.</li>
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

            {activeStep === 5 && (
              <div className="vl-onboarding__step-content">
                <p className="vl-settings__lead">
                  Prepare the static offline shell or local on-device model if supported, or start
                  immediately—<strong>Live Cloud AI is ready in Chats even without local model setup</strong>{' '}
                  {workspace.cloudAIAvailable
                    ? '(configured and available whenever you approve a cloud prompt).'
                    : '(whenever cloud routing is enabled, while local notes, search, Vault, and spreadsheet math work offline right away).'}
                </p>

                <div className="vl-onboarding__readiness-stack">
                  <DeviceStatus
                    readiness={effectiveDeviceReadiness}
                    deviceOnly={
                      workspace.strictState !== 'ONLINE_ALLOWED' && !workspace.aiAvailable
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
              <UiButton
                variant="outline"
                disabled={activeStep === 1}
                onClick={handleBack}
              >
                Back
              </UiButton>
            </div>
            <div className="vl-onboarding__footer-right">
              <UiButton variant="outline" onClick={handleSkipStep}>
                Skip step
              </UiButton>
              <UiButton
                variant="primary"
                icon={activeStep === 5 ? 'check' : undefined}
                onClick={handleSaveAndContinue}
              >
                {activeStep === 5 ? 'Finish setup' : 'Save & continue'}
              </UiButton>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
