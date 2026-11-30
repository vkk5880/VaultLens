import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import {
  formatCloudModelOptionLabel,
  formatServerModelName,
  policyFromTwoAxis,
  readServerCloudModels,
  subscribeServerCloudModels,
  twoAxisFromPolicy,
  type AiAccessMode,
  type CloudSyncMode,
} from '../core/policy/server-models-and-privacy';
import { ConfigStatus } from './ConfigStatus';
import { DeviceStatus, type DeviceReadiness } from './DeviceStatus';
import { LiveConsent } from './LiveConsent';
import { LivePanel } from './LivePanel';
import { OfflineSetup } from './OfflineSetup';
import {
  FIREBASE_ALL_CLOUD_MODEL_GROUPS,
  OnboardingWizard,
  SETUP_COMPOSER_MODE_OPTIONS,
  isCloudComposerMode,
  useSetupPreferences,
  writeSetupPreferences,
  type FirebaseCloudModelGroup,
  type PreferredComposerMode,
} from './OnboardingWizard';
import { PrivacyActivity } from './PrivacyActivity';
import { UiButton, type UiIconName } from './UiButton';
import { UiSelect, UiTextInput } from './UiField';
import { UiStatusPill, UiSwitch, UiTabs, type UiTabItem } from './UiStatus';
import { WorkspaceStorage } from './WorkspaceStorage';
import { WorkspaceSync } from './WorkspaceSync';
import './settings.css';

const DEFAULT_CLOUD_SYNC_OPTIONS: ReadonlyArray<{ value: CloudSyncMode; label: string }> = [
  {
    value: 'LOCAL_ONLY',
    label: 'Local only — stay on this device',
  },
  {
    value: 'ENCRYPTED_CLOUD',
    label: 'Sync on Cloud — encrypted by default (per-note opt-out available)',
  },
];

const DEFAULT_AI_ACCESS_OPTIONS: ReadonlyArray<{ value: AiAccessMode; label: string }> = [
  {
    value: 'NANO_ONLY',
    label: 'Only Nano 4 / Device AI — never send to Cloud models',
  },
  {
    value: 'ANY_MODEL',
    label: 'Allow Any Model — Nano 4 always sees + Cloud AI allowed',
  },
];

export type SettingsSectionId =
  | 'general'
  | 'privacy'
  | 'ai'
  | 'offline'
  | 'storage'
  | 'account'
  | 'backup'
  | 'activity'
  | 'about';

export interface SettingsSectionItem {
  readonly id: SettingsSectionId;
  readonly label: string;
  readonly icon: UiIconName;
}

export const SETTINGS_SECTIONS: readonly SettingsSectionItem[] = [
  { id: 'general', label: 'General', icon: 'info' },
  { id: 'privacy', label: 'Privacy & security', icon: 'shield' },
  { id: 'ai', label: 'AI models', icon: 'chat' },
  { id: 'offline', label: 'Offline setup', icon: 'refresh' },
  { id: 'storage', label: 'Storage & maintenance', icon: 'table' },
  { id: 'account', label: 'Account & sync', icon: 'cloud' },
  { id: 'backup', label: 'Backup & restore', icon: 'lock' },
  { id: 'activity', label: 'Privacy activity', icon: 'document' },
  { id: 'about', label: 'About', icon: 'info' },
] as const;

export type ThemeOption = 'system' | 'light' | 'dark';

export interface SettingsProps {
  workspace: LocalWorkspace;
  selected?: NormalRecord | null | undefined;
  lockEpoch?: number | undefined;
  onChanged?: (() => Promise<void>) | undefined;
  onOpenProductOverview?: (() => void) | undefined;
  theme?: ThemeOption | undefined;
  onThemeChange?: ((next: ThemeOption) => void) | undefined;
  initialSection?: SettingsSectionId | undefined;
  onOpenVault?: (() => void) | undefined;
}

function resolveSettingsDeviceReadiness(workspace: LocalWorkspace): DeviceReadiness {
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

export function Settings({
  workspace,
  selected = null,
  lockEpoch,
  onChanged,
  onOpenProductOverview,
  theme: controlledTheme,
  onThemeChange,
  initialSection,
  onOpenVault,
}: SettingsProps) {
  const baseId = useId();
  const [activeSection, setActiveSection] = useState<SettingsSectionId>(
    initialSection ?? 'general',
  );
  const [guidedSetupOpen, setGuidedSetupOpen] = useState(false);
  const setupPrefs = useSetupPreferences();
  const serverModels = useSyncExternalStore(
    subscribeServerCloudModels,
    readServerCloudModels,
    readServerCloudModels,
  );
  const [state, setState] = useState(workspace.strictState);
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<
    Awaited<ReturnType<LocalWorkspace['routingStatus']>> | null
  >(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState('');
  const [privacyMsg, setPrivacyMsg] = useState('');
  const [prepareStatus, setPrepareStatus] = useState<'idle' | 'downloading' | 'error'>('idle');
  const [prepareProgress, setPrepareProgress] = useState<number | undefined>(undefined);
  const prepareAbortRef = useRef<AbortController | null>(null);
  const [customCloudModelInput, setCustomCloudModelInput] = useState('');
  const [customCloudModelError, setCustomCloudModelError] = useState('');
  const [liveBusy, setLiveBusy] = useState(false);
  const [liveStatusMsg, setLiveStatusMsg] = useState('');
  const liveAbortRef = useRef<AbortController | null>(null);
  const liveSubscribe = useCallback(
    (listener: () => void) =>
      typeof workspace.liveSubscribe === 'function'
        ? workspace.liveSubscribe(listener)
        : () => {},
    [workspace],
  );
  const liveGetSnapshot = useCallback(
    () => (typeof workspace.liveSnapshot === 'function' ? workspace.liveSnapshot() : null),
    [workspace],
  );
  const liveSnap = useSyncExternalStore(liveSubscribe, liveGetSnapshot, liveGetSnapshot);
  const [uncontrolledTheme, setUncontrolledTheme] = useState<ThemeOption>('system');
  const theme = controlledTheme ?? uncontrolledTheme;
  const setTheme = (next: ThemeOption) => {
    if (onThemeChange) {
      onThemeChange(next);
    } else {
      setUncontrolledTheme(next);
    }
  };
  const [reducedMotion, setReducedMotion] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  );

  const handleChanged = useCallback(async () => {
    if (onChanged) {
      await onChanged();
    }
  }, [onChanged]);

  useEffect(() => {
    if (initialSection !== undefined) {
      setActiveSection(initialSection);
    }
  }, [initialSection]);

  useEffect(() => {
    setState(workspace.strictState);
    const timer = window.setInterval(() => setState(workspace.strictState), 400);
    return () => window.clearInterval(timer);
  }, [workspace]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    setReducedMotion(media.matches);
    const onMotionChange = (event: MediaQueryListEvent) => setReducedMotion(event.matches);
    media.addEventListener?.('change', onMotionChange);
    return () => media.removeEventListener?.('change', onMotionChange);
  }, []);

  useEffect(() => {
    if (activeSection !== 'ai') {
      prepareAbortRef.current?.abort();
      prepareAbortRef.current = null;
      setPrepareStatus('idle');
      setPrepareProgress(undefined);
      if (liveSnap?.state === 'CONSENT') {
        workspace.cancelLiveConsent?.();
      }
    }
  }, [activeSection, liveSnap?.state, workspace]);

  useEffect(() => {
    return () => {
      prepareAbortRef.current?.abort();
      prepareAbortRef.current = null;
      liveAbortRef.current?.abort();
      liveAbortRef.current = null;
    };
  }, [workspace]);

  useEffect(() => {
    if (controlledTheme !== undefined) return;
    const root = document.documentElement;
    const previousColorScheme = root.style.colorScheme;
    const previousTheme = root.dataset.theme;
    root.style.colorScheme = theme === 'system' ? 'light dark' : theme;
    if (theme === 'system') {
      delete root.dataset.theme;
    } else {
      root.dataset.theme = theme;
    }
    return () => {
      root.style.colorScheme = previousColorScheme;
      if (previousTheme === undefined) {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = previousTheme;
      }
    };
  }, [controlledTheme, theme]);

  useEffect(() => {
    if (activeSection !== 'ai') return;
    let current = true;
    void workspace
      .routingStatus()
      .then(value => {
        if (current) setConfig(value);
      })
      .catch(() => {
        if (current) setConfig(null);
      });
    return () => {
      current = false;
    };
  }, [workspace, state, refreshing, activeSection]);

  const tabItems: readonly UiTabItem[] = SETTINGS_SECTIONS.map(item => ({
    id: item.id,
    label: item.label,
    icon: item.icon,
    panelId: `${baseId}-panel-${item.id}`,
  }));

  const panelId = `${baseId}-panel-${activeSection}`;
  const baseReadiness = resolveSettingsDeviceReadiness(workspace);
  const deviceReadiness: DeviceReadiness =
    prepareStatus === 'downloading'
      ? { state: 'downloading', progress: prepareProgress }
      : prepareStatus === 'error'
        ? { state: 'error' }
        : baseReadiness;
  const hasNano4 = Boolean(workspace.deviceSupported);
  const effectiveOnlyDevice = hasNano4 ? setupPrefs.onlyDeviceMode : false;
  const effectivePreferredMode: PreferredComposerMode =
    !hasNano4 && setupPrefs.preferredComposerMode === 'prefer-device'
      ? 'auto'
      : setupPrefs.preferredComposerMode;
  const showSettingsCloudModel =
    !effectiveOnlyDevice &&
    (isCloudComposerMode(effectivePreferredMode) || effectivePreferredMode === 'auto');
  const primaryServerModels = serverModels.models.slice(0, 4);
  const selectedCloudModel =
    setupPrefs.preferredCloudModel.trim() || serverModels.defaultModel;
  const primaryCloudModelOptions = [
    ...primaryServerModels.map(modelId => ({
      value: modelId,
      label: formatCloudModelOptionLabel(modelId, serverModels.defaultModel),
    })),
    ...(primaryServerModels.includes(selectedCloudModel)
      ? []
      : [
          {
            value: selectedCloudModel,
            label: `${formatServerModelName(selectedCloudModel)} (${selectedCloudModel})`,
          },
        ]),
  ];
  const baseCatalogModelSet = new Set<string>(
    FIREBASE_ALL_CLOUD_MODEL_GROUPS.flatMap(grp => grp.models.map(item => item.value)),
  );
  const serverCatalogModels = serverModels.models.filter(
    modelId => !baseCatalogModelSet.has(modelId),
  );
  const serverModelGroup: readonly FirebaseCloudModelGroup[] =
    serverCatalogModels.length > 0
      ? [
          {
            id: 'server-configured-cloud',
            group: 'Server-Configured Cloud Models',
            label: 'Server-Configured Cloud Models',
            description:
              'Dynamic Gemini 4 & Firebase AI Logic models configured by Remote Config for this workspace.',
            models: serverCatalogModels.map(modelId => ({
              value: modelId,
              label: formatServerModelName(modelId),
              badge: modelId === serverModels.defaultModel ? 'Default' : 'Server',
              description:
                modelId === serverModels.defaultModel
                  ? 'Default Firebase AI Logic Cloud model configured for Auto fallback and Cloud routing.'
                  : 'Server-configured Firebase AI Logic Cloud model.',
            })),
          },
        ]
      : [];
  const combinedCatalogModelSet = new Set<string>([
    ...baseCatalogModelSet,
    ...serverModels.models,
  ]);
  const extraVerifiedCloudModels = (workspace.verifiedCloudModels ?? [])
    .map(modelId => modelId.trim())
    .filter(modelId => Boolean(modelId) && !combinedCatalogModelSet.has(modelId));
  const allDeepCloudModelGroups: readonly FirebaseCloudModelGroup[] = [
    ...serverModelGroup,
    ...FIREBASE_ALL_CLOUD_MODEL_GROUPS,
    ...(extraVerifiedCloudModels.length > 0
      ? [
          {
            id: 'workspace-verified-extra',
            group: 'Additional Verified Workspace Models',
            label: 'Additional Verified Workspace Models',
            description: 'Additional Firebase AI Logic models enabled in this workspace release.',
            models: extraVerifiedCloudModels.map(modelId => ({
              value: modelId,
              label: formatServerModelName(modelId),
              badge: 'Verified',
              description: 'Configured Firebase AI Logic model in current workspace release.',
            })),
          },
        ]
      : []),
  ];

  const handleApplyCustomCloudModel = () => {
    const trimmed = customCloudModelInput.trim();
    if (!trimmed) {
      setCustomCloudModelError('Enter a Firebase AI Logic model ID to apply.');
      return;
    }
    if (trimmed.length > 128 || !/^[a-zA-Z0-9._:-]+$/.test(trimmed)) {
      setCustomCloudModelError(
        'Model ID may only contain letters, numbers, hyphens, underscores, dots, or colons.',
      );
    } else {
      setCustomCloudModelError('');
      writeSetupPreferences({
        preferredCloudModel: trimmed,
        ...(setupPrefs.onlyDeviceMode ? { onlyDeviceMode: false } : {}),
        ...(setupPrefs.preferredComposerMode === 'prefer-device'
          ? { preferredComposerMode: 'prefer-cloud' }
          : {}),
      });
    }
  };
  const browserLocale =
    typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';
  const defaultTwoAxis = twoAxisFromPolicy({
    egress: setupPrefs.defaultEgress,
    sync: setupPrefs.defaultSync,
  });
  const syncHelperText =
    defaultTwoAxis.syncMode === 'ENCRYPTED_CLOUD'
      ? 'New notes and chats sync end-to-end encrypted to Cloud by default; individual notes and chats can still opt out.'
      : 'New notes and chats remain strictly on this device unless explicitly enabled for Cloud Sync.';
  const aiAccessHelperText =
    defaultTwoAxis.aiAccess === 'ANY_MODEL'
      ? 'Gemini Nano 4 on-device AI always sees your notes and chats, and Cloud AI models are allowed when Cloud routing is active.'
      : 'Only Gemini Nano 4 / on-device AI can access new notes and chats; plaintext is never sent to Cloud models.';

  const handleDefaultCloudSyncChange = (rawValue: string) => {
    if (rawValue !== 'LOCAL_ONLY' && rawValue !== 'ENCRYPTED_CLOUD') return;
    const nextSyncMode: CloudSyncMode = rawValue;
    const { egress, sync } = policyFromTwoAxis(defaultTwoAxis.aiAccess, nextSyncMode);
    writeSetupPreferences({ defaultEgress: egress, defaultSync: sync });
  };

  const handleDefaultAiAccessChange = (rawValue: string) => {
    if (rawValue !== 'NANO_ONLY' && rawValue !== 'ANY_MODEL') return;
    const nextAiAccess: AiAccessMode = rawValue;
    const { egress, sync } = policyFromTwoAxis(nextAiAccess, defaultTwoAxis.syncMode);
    writeSetupPreferences({ defaultEgress: egress, defaultSync: sync });
  };

  const handlePrepareDeviceModel =
    typeof workspace.prepareAI === 'function'
      ? () => {
          if (prepareAbortRef.current || busy) return;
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
      : undefined;

  return (
    <section aria-label="Privacy and appearance settings" className="vl-settings">
      <div className="vl-settings__header">
        <h2 className="vl-heading-page">Settings</h2>
        <div className="vl-settings__header-actions">
          <UiButton
            variant={guidedSetupOpen ? 'secondary' : 'outline'}
            icon="shield"
            aria-expanded={guidedSetupOpen}
            onClick={() => {
              if (!guidedSetupOpen) {
                writeSetupPreferences({ dismissed: false, currentStep: 1 });
                setGuidedSetupOpen(true);
              } else {
                setGuidedSetupOpen(false);
              }
            }}
          >
            Guided setup
          </UiButton>
        </div>
      </div>

      {guidedSetupOpen ? (
        <OnboardingWizard
          workspace={workspace}
          theme={theme}
          onThemeChange={setTheme}
          deviceReadiness={deviceReadiness}
          onPrepareModel={handlePrepareDeviceModel}
          onOpenVault={onOpenVault}
          mode="settings"
          onComplete={() => setGuidedSetupOpen(false)}
          onDismiss={() => setGuidedSetupOpen(false)}
        />
      ) : null}

      <div className="vl-settings__layout">
        <div className="vl-settings__nav">
          <UiTabs
            label="Settings categories"
            variant="underline"
            tabs={tabItems}
            activeId={activeSection}
            onSelect={id => setActiveSection(id as SettingsSectionId)}
          />
        </div>

        <div
          id={panelId}
          role="tabpanel"
          aria-label={SETTINGS_SECTIONS.find(s => s.id === activeSection)?.label ?? 'Settings'}
          className="vl-settings__panel"
        >
          {activeSection === 'general' && (
            <section aria-label="General settings" className="vl-card vl-settings__card">
              <div className="vl-settings__card-header">
                <h3 className="vl-heading-section">General</h3>
              </div>
              <UiSelect
                label="Appearance"
                value={theme}
                onChange={event => setTheme(event.target.value as ThemeOption)}
                options={[
                  { value: 'system', label: 'System' },
                  { value: 'light', label: 'Light' },
                  { value: 'dark', label: 'Dark' },
                ]}
              />
              <div className="vl-settings__defaults">
                <UiSwitch
                  label="Only Device mode"
                  description={
                    hasNano4
                      ? 'Keep all AI strictly on this device and hide Cloud AI modes and Cloud model selection everywhere.'
                      : 'Unavailable on this device — Gemini Nano 4 is not supported by this browser/device. Auto mode automatically uses Firebase AI Logic Cloud.'
                  }
                  disabled={!hasNano4}
                  checked={hasNano4 ? setupPrefs.onlyDeviceMode : false}
                  onCheckedChange={checked => {
                    if (!hasNano4) return;
                    writeSetupPreferences({ onlyDeviceMode: checked });
                  }}
                />
                <UiSwitch
                  label="Auto-name notes & chats with AI"
                  description="Automatically generate concise titles for newly captured notes and chat threads."
                  checked={setupPrefs.autoNameNotesAndChats}
                  onCheckedChange={checked => {
                    writeSetupPreferences({ autoNameNotesAndChats: checked });
                  }}
                />
                <div className="vl-settings__two-axis">
                  <UiSelect
                    label="Default Cloud Sync"
                    value={defaultTwoAxis.syncMode}
                    helperText={syncHelperText}
                    onChange={event => handleDefaultCloudSyncChange(event.target.value)}
                    options={[...DEFAULT_CLOUD_SYNC_OPTIONS]}
                  />
                  <UiSelect
                    label="Default Note/Data AI Access"
                    value={defaultTwoAxis.aiAccess}
                    helperText={aiAccessHelperText}
                    onChange={event => handleDefaultAiAccessChange(event.target.value)}
                    options={[...DEFAULT_AI_ACCESS_OPTIONS]}
                  />
                </div>
              </div>
              <dl className="vl-settings__facts">
                <div className="vl-settings__fact-row">
                  <dt>Language</dt>
                  <dd>English</dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Browser locale</dt>
                  <dd>{browserLocale}</dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Reduced motion</dt>
                  <dd>{reducedMotion ? 'Reduced (system preference)' : 'Standard (follows system)'}</dd>
                </div>
              </dl>
            </section>
          )}

          {activeSection === 'privacy' && (
            <section aria-label="Privacy and security" className="vl-card vl-settings__card">
              <div className="vl-settings__card-header">
                <h3 className="vl-heading-section">Privacy &amp; security</h3>
                <UiStatusPill
                  label={
                    state === 'STRICT_READY'
                      ? 'Device Only active'
                      : state === 'ONLINE_ALLOWED'
                        ? 'Online session permitted · Review required'
                        : 'Verifying privacy…'
                  }
                  tone={
                    state === 'STRICT_READY'
                      ? 'privacy'
                      : state === 'ONLINE_ALLOWED'
                        ? 'cloud'
                        : 'warning'
                  }
                  pending={state === 'STRICT_PENDING'}
                  icon={
                    state === 'STRICT_READY'
                      ? 'shield'
                      : state === 'ONLINE_ALLOWED'
                        ? 'cloud'
                        : undefined
                  }
                />
              </div>

              <p role="status">
                Device Only:{' '}
                {state === 'STRICT_READY'
                  ? 'on — verified by host'
                  : state === 'ONLINE_ALLOWED'
                    ? 'off — authorized session'
                    : 'on — teardown or setup pending'}
              </p>

              <div className="vl-settings__actions">
                <UiButton
                  variant="primary"
                  icon="shield"
                  busy={busy}
                  disabled={busy || state === 'STRICT_READY'}
                  onClick={() => {
                    setBusy(true);
                    setPrivacyMsg('');
                    void workspace
                      .enforceDeviceOnly()
                      .then(next => {
                        setState(next);
                        setPrivacyMsg(
                          next === 'STRICT_READY'
                            ? 'Device Only verified active.'
                            : 'Local sessions closed. Prepare Offline setup and reload to verify strict offline isolation.',
                        );
                      })
                      .catch(() => {
                        setState('STRICT_PENDING');
                        setPrivacyMsg('Could not complete strict verification; local protections remain enforced.');
                      })
                      .finally(() => setBusy(false));
                  }}
                >
                  Return to Device Only
                </UiButton>
              </div>

              {privacyMsg ? (
                <p aria-live="polite" className="vl-text-meta">
                  {privacyMsg}
                </p>
              ) : null}

              {state === 'STRICT_READY' && (
                <p className="vl-settings__lead">
                  Device Only is verified active. All cloud AI, encrypted sync, search grounding,
                  and Live sessions remain off.
                </p>
              )}
              <p className="vl-settings__lead">
                Online access requires a separate explicit review or setup. Vault locking is
                independent. Free quota: not verified here.
              </p>

              <div className="vl-settings__defaults">
                <div className="vl-settings__two-axis">
                  <UiSelect
                    label="Default Cloud Sync"
                    value={defaultTwoAxis.syncMode}
                    helperText={syncHelperText}
                    onChange={event => handleDefaultCloudSyncChange(event.target.value)}
                    options={[...DEFAULT_CLOUD_SYNC_OPTIONS]}
                  />
                  <UiSelect
                    label="Default Note/Data AI Access"
                    value={defaultTwoAxis.aiAccess}
                    helperText={aiAccessHelperText}
                    onChange={event => handleDefaultAiAccessChange(event.target.value)}
                    options={[...DEFAULT_AI_ACCESS_OPTIONS]}
                  />
                </div>
                <UiSwitch
                  label="Auto-name notes & chats with AI"
                  description="Automatically generate concise titles for newly captured notes and chat threads."
                  checked={setupPrefs.autoNameNotesAndChats}
                  onCheckedChange={checked => {
                    writeSetupPreferences({ autoNameNotesAndChats: checked });
                  }}
                />
              </div>

              <dl className="vl-settings__facts">
                <div className="vl-settings__fact-row">
                  <dt>Vault protection</dt>
                  <dd>Independent password-derived AES-GCM lock</dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Cloud AI</dt>
                  <dd>
                    {workspace.cloudAIAvailable
                      ? 'Configured (requires per-request review in Chats)'
                      : 'Not configured'}
                  </dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Encrypted sync</dt>
                  <dd>{workspace.syncEnabled ? 'Available in Account & sync' : 'Unavailable'}</dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Local speech</dt>
                  <dd>
                    {workspace.localSpeechAvailable
                      ? 'Available in this browser session'
                      : 'Unavailable in current mode or browser'}
                  </dd>
                </div>
              </dl>
            </section>
          )}

          {activeSection === 'ai' && (
            <div className="vl-settings__panel">
              <section
                aria-label="AI mode and Firebase AI Logic model"
                className="vl-card vl-settings__card"
              >
                <div className="vl-settings__card-header">
                  <h3 className="vl-heading-section">AI mode &amp; Firebase AI Logic</h3>
                  <UiStatusPill
                    label={
                      effectiveOnlyDevice
                        ? 'Only Device mode'
                        : isCloudComposerMode(effectivePreferredMode)
                          ? 'Cloud routing'
                          : effectivePreferredMode === 'prefer-device'
                            ? 'Device only routing'
                            : 'Auto routing'
                    }
                    tone={
                      !effectiveOnlyDevice && isCloudComposerMode(effectivePreferredMode)
                        ? 'cloud'
                        : 'privacy'
                    }
                    icon={
                      !effectiveOnlyDevice && isCloudComposerMode(effectivePreferredMode)
                        ? 'cloud'
                        : 'shield'
                    }
                  />
                </div>

                <UiSwitch
                  label="Only Device mode"
                  description={
                    hasNano4
                      ? 'Keep all AI strictly on this device. When enabled, Cloud AI modes and Cloud model selection are hidden everywhere.'
                      : 'Unavailable on this device — Gemini Nano 4 is not supported by this browser/device. Auto mode automatically uses Firebase AI Logic Cloud.'
                  }
                  disabled={!hasNano4}
                  checked={hasNano4 ? setupPrefs.onlyDeviceMode : false}
                  onCheckedChange={checked => {
                    if (!hasNano4) return;
                    writeSetupPreferences({ onlyDeviceMode: checked });
                  }}
                />

                {!effectiveOnlyDevice ? (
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
                            ? isCloudComposerMode(effectivePreferredMode)
                            : effectivePreferredMode === option.value);
                        const radioId = `${baseId}-settings-composer-${option.value}`;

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
                                name={`${baseId}-settings-preferred-composer-mode`}
                                value={option.value}
                                checked={checked}
                                disabled={optionDisabled}
                                onChange={() => {
                                  if (optionDisabled) return;
                                  writeSetupPreferences({ preferredComposerMode: option.value });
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

                    {showSettingsCloudModel ? (
                      <div className="vl-onboarding__nested-field">
                        <UiSelect
                          label="Firebase AI Logic Cloud model"
                          value={selectedCloudModel}
                          helperText={`Select which Gemini model Firebase AI Logic uses for Cloud responses and Auto fallback (default: ${formatServerModelName(serverModels.defaultModel)}).`}
                          onChange={event => {
                            setCustomCloudModelError('');
                            writeSetupPreferences({
                              preferredCloudModel: event.target.value,
                              ...(setupPrefs.onlyDeviceMode ? { onlyDeviceMode: false } : {}),
                              ...(setupPrefs.preferredComposerMode === 'prefer-device'
                                ? { preferredComposerMode: 'prefer-cloud' }
                                : {}),
                            });
                          }}
                          options={primaryCloudModelOptions}
                        />

                        <details
                          className="vl-settings__deep-models"
                          style={{ marginTop: 'var(--space-3)' }}
                        >
                          <summary
                            className="vl-settings__deep-models-summary"
                            style={{ cursor: 'pointer', fontWeight: 600 }}
                          >
                            All available Cloud models (deep selection)
                          </summary>

                          <div
                            className="vl-settings__deep-models-body"
                            style={{
                              display: 'grid',
                              gap: 'var(--space-4)',
                              marginTop: 'var(--space-3)',
                            }}
                          >
                            {allDeepCloudModelGroups.map(group => (
                              <div
                                key={group.id}
                                className="vl-settings__deep-model-group"
                                style={{ display: 'grid', gap: 'var(--space-2)' }}
                              >
                                <div>
                                  <h4
                                    className="vl-heading-card"
                                    style={{ margin: 0, fontSize: '0.95rem' }}
                                  >
                                    {group.label}
                                  </h4>
                                  <p className="vl-text-meta" style={{ margin: '0.2rem 0 0' }}>
                                    {group.description}
                                  </p>
                                </div>

                                <div
                                  className="vl-onboarding__choice-list"
                                  role="group"
                                  aria-label={group.label}
                                >
                                  {group.models.map(model => {
                                    const isSelected = selectedCloudModel === model.value;
                                    return (
                                      <button
                                        key={model.value}
                                        type="button"
                                        aria-pressed={isSelected}
                                        data-model-id={model.value}
                                        onClick={() => {
                                          setCustomCloudModelError('');
                                          writeSetupPreferences({
                                            preferredCloudModel: model.value,
                                            ...(setupPrefs.onlyDeviceMode ? { onlyDeviceMode: false } : {}),
                                            ...(setupPrefs.preferredComposerMode === 'prefer-device'
                                              ? { preferredComposerMode: 'prefer-cloud' }
                                              : {}),
                                          });
                                        }}
                                        className={
                                          isSelected
                                            ? 'vl-onboarding__choice vl-onboarding__choice--selected'
                                            : 'vl-onboarding__choice'
                                        }
                                        style={{ width: '100%', textAlign: 'left' }}
                                      >
                                        <span className="vl-onboarding__choice-body">
                                          <span className="vl-onboarding__choice-top">
                                            <span className="vl-onboarding__choice-title">
                                              {model.label}{' '}
                                              <code className="vl-text-meta">({model.value})</code>
                                            </span>
                                            <UiStatusPill
                                              label={isSelected ? 'Active' : model.badge}
                                              tone={isSelected ? 'cloud' : 'neutral'}
                                            />
                                          </span>
                                          <span className="vl-onboarding__choice-desc">
                                            {model.description}
                                          </span>
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            ))}

                            <div
                              className="vl-settings__custom-model"
                              style={{
                                display: 'flex',
                                alignItems: 'flex-end',
                                gap: 'var(--space-2)',
                                flexWrap: 'wrap',
                              }}
                            >
                              <div style={{ flex: '1 1 16rem', minWidth: 0 }}>
                                <UiTextInput
                                  label="Custom Firebase AI Logic model ID"
                                  placeholder={`e.g. ${serverModels.defaultModel}`}
                                  maxLength={128}
                                  value={customCloudModelInput}
                                  error={customCloudModelError || undefined}
                                  helperText="Enter any newly released Gemini model ID supported by Firebase AI Logic."
                                  onChange={event => {
                                    setCustomCloudModelInput(event.target.value);
                                    if (customCloudModelError) setCustomCloudModelError('');
                                  }}
                                  onKeyDown={event => {
                                    if (event.key === 'Enter') {
                                      event.preventDefault();
                                      handleApplyCustomCloudModel();
                                    }
                                  }}
                                />
                              </div>
                              <UiButton
                                type="button"
                                variant="secondary"
                                onClick={handleApplyCustomCloudModel}
                              >
                                Apply
                              </UiButton>
                            </div>
                          </div>
                        </details>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <p className="vl-settings__lead">
                    Only Device mode is enabled. Cloud AI routing modes and Firebase AI Logic model
                    selection are hidden across the workspace.
                  </p>
                )}
              </section>

              <DeviceStatus
                readiness={deviceReadiness}
                deviceOnly={
                  effectiveOnlyDevice ||
                  (state !== 'ONLINE_ALLOWED' && !workspace.aiAvailable)
                }
                onPrepare={handlePrepareDeviceModel}
              />
              {config && (
                <ConfigStatus
                  status={config}
                  canRefresh={workspace.configRefreshAvailable}
                  refreshing={refreshing || busy}
                  refreshMessage={refreshMsg}
                  onRefresh={() => {
                    if (refreshing || busy || !workspace.configRefreshAvailable) return;
                    setRefreshing(true);
                    setRefreshMsg('');
                    void workspace
                      .refreshRoutingConfig(AbortSignal.timeout(30000))
                      .then(() => {
                        setRefreshMsg('Routing configuration refreshed and Device Only restored.');
                      })
                      .catch(() => {
                        setRefreshMsg('Routing configuration refresh unavailable or throttled.');
                      })
                      .finally(() => setRefreshing(false));
                  }}
                />
              )}
              {workspace.liveAvailable && liveSnap ? (
                <>
                  <LivePanel
                    state={liveSnap.state}
                    micActive={liveSnap.micActive}
                    model={liveSnap.model ?? undefined}
                    statusDetail={liveStatusMsg || liveSnap.statusDetail || undefined}
                    startDisabled={busy || liveBusy || !workspace.chatAIIdle}
                    onStart={() => {
                      setLiveStatusMsg('');
                      try {
                        workspace.requestLiveConsent();
                      } catch {
                        setLiveStatusMsg(
                          'Finish any active workspace session or lock Vault before starting Gemini Live.',
                        );
                      }
                    }}
                    onToggleMic={enabled => {
                      void workspace.toggleLiveMic(enabled).catch(() => {
                        setLiveStatusMsg('Microphone capture unavailable or denied.');
                      });
                    }}
                    onStop={() => {
                      liveAbortRef.current?.abort();
                      liveAbortRef.current = null;
                      setLiveBusy(true);
                      void workspace
                        .stopLiveSession()
                        .catch(() => {})
                        .finally(() => {
                          setLiveBusy(false);
                        });
                    }}
                  />
                  {liveSnap.state === 'CONSENT' && liveSnap.spec ? (
                    <LiveConsent
                      spec={liveSnap.spec}
                      disabled={busy || liveBusy}
                      onConfirm={() => {
                        if (liveBusy) return;
                        liveAbortRef.current?.abort();
                        const controller = new AbortController();
                        liveAbortRef.current = controller;
                        setLiveBusy(true);
                        setLiveStatusMsg('');
                        void workspace
                          .confirmLiveSession(true, controller.signal)
                          .catch(() => {
                            if (liveAbortRef.current === controller) {
                              setLiveStatusMsg(
                                'Unable to open Gemini Live session. Verify network access and permissions.',
                              );
                            }
                          })
                          .finally(() => {
                            if (liveAbortRef.current === controller) {
                              liveAbortRef.current = null;
                            }
                            setLiveBusy(false);
                          });
                      }}
                      onCancel={() => {
                        setLiveStatusMsg('');
                        workspace.cancelLiveConsent();
                      }}
                    />
                  ) : null}
                </>
              ) : (
                <LivePanel />
              )}
            </div>
          )}

          {activeSection === 'offline' && <OfflineSetup workspace={workspace} />}

          {activeSection === 'storage' && (
            <WorkspaceStorage workspace={workspace} onChanged={handleChanged} />
          )}

          {activeSection === 'account' && (
            <WorkspaceSync
              workspace={workspace}
              selected={selected}
              lockEpoch={lockEpoch}
              onChanged={handleChanged}
            />
          )}

          {activeSection === 'backup' && (
            <div className="vl-settings__panel">
              <div className="vl-card vl-settings__card">
                <div className="vl-settings__card-header">
                  <h3 className="vl-heading-section">Backup &amp; restore</h3>
                </div>
                <p className="vl-settings__lead">
                  Export encrypted <code>.vlbak</code> archives or verify and restore local records
                  without overwriting existing entries.
                </p>
              </div>
              <WorkspaceStorage workspace={workspace} onChanged={handleChanged} view="backup" />
            </div>
          )}

          {activeSection === 'activity' && <PrivacyActivity workspace={workspace} />}

          {activeSection === 'about' && (
            <section aria-label="About VaultLens" className="vl-card vl-settings__card">
              <div className="vl-settings__card-header">
                <h3 className="vl-heading-section">About VaultLens</h3>
                <UiStatusPill label="Local-first SPA" tone="privacy" icon="shield" />
              </div>
              <p className="vl-settings__lead">
                VaultLens stores notes, documents, spreadsheets, and chats locally in your
                browser with Device Only enabled by default.
              </p>
              <dl className="vl-settings__facts">
                <div className="vl-settings__fact-row">
                  <dt>Privacy architecture</dt>
                  <dd>Strict Device Only default with explicit per-request cloud consent</dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Vault protection</dt>
                  <dd>Independent password-derived AES-GCM encryption and session locking</dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Analytics engine</dt>
                  <dd>Deterministic local fixed-scale decimal computation</dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Telemetry</dt>
                  <dd>No background upload or remote analytics</dd>
                </div>
              </dl>
              <div className="vl-settings__actions">
                <UiButton
                  variant="outline"
                  icon="info"
                  onClick={() => {
                    workspace.cancelAI?.();
                    void workspace.cancelCloudAI?.();
                    if (onOpenProductOverview) {
                      onOpenProductOverview();
                    } else if (
                      typeof window !== 'undefined' &&
                      window.location.hash !== '#about'
                    ) {
                      window.location.hash = '#about';
                    }
                  }}
                >
                  Product overview
                </UiButton>
              </div>
            </section>
          )}
        </div>
      </div>
    </section>
  );
}
