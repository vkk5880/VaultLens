import { useId, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { DeviceStatus, type DeviceReadiness } from './DeviceStatus';
import { OfflineSetup, type OfflineShellState } from './OfflineSetup';
import {
  OnboardingWizard,
  useSetupPreferences,
  type OnboardingThemeOption,
} from './OnboardingWizard';
import { UiIcon, type UiIconName } from './UiButton';
import { UiBanner, UiProgress } from './UiFeedback';

export interface WorkspaceWelcomeProps {
  loading?: boolean | undefined;
  storageError?: string | null | undefined;
  busy?: boolean | undefined;
  workspace?: LocalWorkspace | undefined;
  deviceReadiness?: DeviceReadiness | undefined;
  deviceOnly?: boolean | undefined;
  onPrepareModel?: (() => void) | undefined;
  theme?: OnboardingThemeOption | undefined;
  onThemeChange?: ((next: OnboardingThemeOption) => void) | undefined;
  onOpenVault?: (() => void) | undefined;
  onAskKnowledge: () => void;
  onExploreDocument: () => void;
  onAnalyzeSpreadsheet: () => void;
  onCaptureKnowledge: () => void;
}

interface WelcomeCardItem {
  id: string;
  title: string;
  description: string;
  icon: UiIconName;
  onAction: () => void;
}

function resolveWelcomeDeviceReadiness(
  deviceReadiness?: DeviceReadiness,
  workspace?: LocalWorkspace,
): DeviceReadiness | null {
  if (deviceReadiness) return deviceReadiness;
  if (!workspace) return null;
  const raw = workspace.deviceReadiness ?? workspace.aiState;
  switch (raw) {
    case 'unsupported':
      return { state: 'unavailable', reason: 'unsupported' };
    case 'unavailable':
      return { state: 'unavailable', reason: 'not-configured' };
    case 'downloadable':
      return { state: 'downloadable' };
    case 'downloading':
      return { state: 'downloading' };
    case 'ready':
      return { state: 'ready' };
    case 'error':
      return { state: 'error' };
    default:
      return null;
  }
}

export function WorkspaceWelcome({
  loading = false,
  storageError,
  busy = false,
  workspace,
  deviceReadiness,
  deviceOnly,
  onPrepareModel,
  theme,
  onThemeChange,
  onOpenVault,
  onAskKnowledge,
  onExploreDocument,
  onAnalyzeSpreadsheet,
  onCaptureKnowledge,
}: WorkspaceWelcomeProps) {
  const baseId = useId();
  const [shellState, setShellState] = useState<OfflineShellState>('checking');
  const setupPrefs = useSetupPreferences();
  const trimmedError = storageError?.trim() ?? '';

  const resolvedReadiness = resolveWelcomeDeviceReadiness(deviceReadiness, workspace);
  const resolvedDeviceOnly =
    deviceOnly ?? (workspace ? workspace.strictState !== 'ONLINE_ALLOWED' : true);
  const hasExplicitDeviceProp = deviceReadiness !== undefined;
  const isActionableOrBlockedDevice =
    resolvedReadiness !== null &&
    (resolvedReadiness.state === 'downloadable' ||
      resolvedReadiness.state === 'downloading' ||
      resolvedReadiness.state === 'error' ||
      (resolvedReadiness.state === 'unavailable' && resolvedReadiness.reason === 'blocked'));
  const showDeviceCard =
    resolvedReadiness !== null &&
    resolvedReadiness.state !== 'ready' &&
    (hasExplicitDeviceProp || isActionableOrBlockedDevice);
  const showOfflineCard = Boolean(workspace);
  const showOnboarding = Boolean(workspace && !setupPrefs.completed && !setupPrefs.dismissed);
  const wizardOnReadinessStep = showOnboarding && setupPrefs.currentStep === 6;
  const showReadinessRegion = showDeviceCard || (showOfflineCard && shellState !== 'ready');

  const cards: readonly WelcomeCardItem[] = [
    {
      id: 'ask',
      title: 'Ask your knowledge',
      description: 'Start a private local chat grounded in your saved workspace.',
      icon: 'chat',
      onAction: onAskKnowledge,
    },
    {
      id: 'document',
      title: 'Explore a document',
      description: 'Import a local PDF, text, or office file for on-device inspection.',
      icon: 'document',
      onAction: onExploreDocument,
    },
    {
      id: 'spreadsheet',
      title: 'Analyze a spreadsheet',
      description: 'Open CSV or Excel datasets for exact local computation.',
      icon: 'chart',
      onAction: onAnalyzeSpreadsheet,
    },
    {
      id: 'capture',
      title: 'Capture knowledge',
      description: 'Save structured notes, facts, contacts, tasks, or receipts locally.',
      icon: 'plus',
      onAction: onCaptureKnowledge,
    },
  ];

  return (
    <section className="vl-welcome" aria-label="Workspace welcome">
      <div className="vl-welcome__hero">
        <span className="vl-welcome__halo" aria-hidden="true">
          <UiIcon name="shield" size={40} />
        </span>
        <h1 className="vl-heading-welcome">Your knowledge. Your control.</h1>
        <p className="vl-welcome__subtitle">
          Device Only is on by default — private local capture, deterministic spreadsheet
          math, and explicit consent before a single byte leaves your device.
        </p>
      </div>

      {trimmedError ? (
        <UiBanner
          tone="danger"
          title="Local storage unavailable"
          message={trimmedError}
        />
      ) : loading ? (
        <div className="vl-card vl-welcome__status">
          <UiProgress variant="spinner" label="Opening local storage…" />
        </div>
      ) : (
        <>
          <div className="vl-welcome__grid">
            {cards.map(card => {
              const titleId = `${baseId}-${card.id}-title`;
              const descId = `${baseId}-${card.id}-desc`;
              return (
                <button
                  key={card.id}
                  type="button"
                  className="vl-card vl-welcome__card"
                  aria-labelledby={titleId}
                  aria-describedby={descId}
                  disabled={busy}
                  onClick={card.onAction}
                >
                  <span className="vl-welcome__card-icon" aria-hidden="true">
                    <UiIcon name={card.icon} size={20} />
                  </span>
                  <span className="vl-welcome__card-copy">
                    <span id={titleId} className="vl-heading-card">
                      {card.title}
                    </span>
                    <span id={descId} className="vl-welcome__card-desc">
                      {card.description}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>

          {showOnboarding && workspace ? (
            <OnboardingWizard
              workspace={workspace}
              theme={theme}
              onThemeChange={onThemeChange}
              deviceReadiness={resolvedReadiness ?? undefined}
              onPrepareModel={onPrepareModel}
              onOpenVault={onOpenVault}
              collapsible
              mode="welcome"
            />
          ) : null}

          {!wizardOnReadinessStep && (showDeviceCard || showOfflineCard) ? (
            <div
              className="vl-welcome__readiness"
              aria-label={showReadinessRegion ? 'First-use readiness guidance' : undefined}
            >
              {showDeviceCard && resolvedReadiness ? (
                <DeviceStatus
                  readiness={resolvedReadiness}
                  deviceOnly={resolvedDeviceOnly}
                  onPrepare={onPrepareModel}
                  compact
                />
              ) : null}
              {workspace ? (
                <OfflineSetup
                  workspace={workspace}
                  compact
                  hideWhenReady
                  onStateChange={setShellState}
                />
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
