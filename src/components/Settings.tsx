import { useCallback, useEffect, useId, useState } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { ConfigStatus } from './ConfigStatus';
import { DeviceStatus, type DeviceReadiness } from './DeviceStatus';
import { LivePanel } from './LivePanel';
import { OfflineSetup } from './OfflineSetup';
import { PrivacyActivity } from './PrivacyActivity';
import { UiButton, type UiIconName } from './UiButton';
import { UiSelect } from './UiField';
import { UiStatusPill, UiTabs, type UiTabItem } from './UiStatus';
import { WorkspaceStorage } from './WorkspaceStorage';
import { WorkspaceSync } from './WorkspaceSync';
import './settings.css';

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

export interface SettingsProps {
  workspace: LocalWorkspace;
  selected?: NormalRecord | null | undefined;
  lockEpoch?: number | undefined;
  onChanged?: (() => Promise<void>) | undefined;
  onOpenProductOverview?: (() => void) | undefined;
}

type ThemeOption = 'system' | 'light' | 'dark';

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
}: SettingsProps) {
  const baseId = useId();
  const [activeSection, setActiveSection] = useState<SettingsSectionId>('general');
  const [state, setState] = useState(workspace.strictState);
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<
    Awaited<ReturnType<LocalWorkspace['routingStatus']>> | null
  >(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMsg, setRefreshMsg] = useState('');
  const [theme, setTheme] = useState<ThemeOption>('system');

  const handleChanged = useCallback(async () => {
    if (onChanged) {
      await onChanged();
    }
  }, [onChanged]);

  useEffect(() => {
    setState(workspace.strictState);
    const timer = window.setInterval(() => setState(workspace.strictState), 400);
    return () => window.clearInterval(timer);
  }, [workspace]);

  useEffect(() => {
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
  }, [theme]);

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
  const deviceReadiness = resolveSettingsDeviceReadiness(workspace);

  return (
    <section aria-label="Privacy and appearance settings" className="vl-settings">
      <div className="vl-settings__header">
        <h2 className="vl-heading-page">Settings</h2>
      </div>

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
              <dl className="vl-settings__facts">
                <div className="vl-settings__fact-row">
                  <dt>Language</dt>
                  <dd>English</dd>
                </div>
                <div className="vl-settings__fact-row">
                  <dt>Reduced motion</dt>
                  <dd>Motion follows the system preference.</dd>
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
                    void workspace
                      .enforceDeviceOnly()
                      .then(setState)
                      .catch(() => setState('STRICT_PENDING'))
                      .finally(() => setBusy(false));
                  }}
                >
                  Return to Device Only
                </UiButton>
              </div>

              {state === 'STRICT_READY' && (
                <p className="vl-settings__lead">
                  Device Only is verified active. All cloud, sync, search grounding, Live, and
                  local-speech P1 gates remain off.
                </p>
              )}
              <p className="vl-settings__lead">
                Online access requires a separate explicit review or setup. Vault locking is
                independent. Free quota: not verified here.
              </p>
            </section>
          )}

          {activeSection === 'ai' && (
            <div className="vl-settings__panel">
              <DeviceStatus
                readiness={deviceReadiness}
                deviceOnly={state !== 'ONLINE_ALLOWED'}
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
              <LivePanel />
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
                  Export encrypted `.vlbak` archives or verify and restore local records without
                  overwriting existing entries.
                </p>
              </div>
              <WorkspaceStorage workspace={workspace} onChanged={handleChanged} />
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
