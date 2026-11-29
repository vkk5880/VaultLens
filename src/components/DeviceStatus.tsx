import { UiButton, type UiIconName } from './UiButton';
import { UiProgress } from './UiFeedback';
import { UiStatusPill, type UiStatusTone } from './UiStatus';

export type DeviceReadiness =
  | { state: 'unavailable'; reason: 'unsupported' | 'not-configured' | 'blocked' }
  | { state: 'downloadable' }
  | { state: 'downloading'; progress?: number | undefined }
  | { state: 'ready' }
  | { state: 'error' };

export interface DeviceStatusProps {
  readiness: DeviceReadiness;
  deviceOnly: boolean;
  onPrepare?: (() => void) | undefined;
  compact?: boolean | undefined;
  className?: string | undefined;
}

function pillConfig(readiness: DeviceReadiness): {
  label: string;
  tone: UiStatusTone;
  pending: boolean;
  icon: UiIconName;
} {
  switch (readiness.state) {
    case 'ready':
      return { label: 'Model ready', tone: 'privacy', pending: false, icon: 'check' };
    case 'downloading':
      return { label: 'Preparing model…', tone: 'warning', pending: true, icon: 'refresh' };
    case 'downloadable':
      return { label: 'Needs preparation', tone: 'warning', pending: false, icon: 'info' };
    case 'error':
      return { label: 'Preparation failed', tone: 'danger', pending: false, icon: 'warning' };
    case 'unavailable':
      if (readiness.reason === 'blocked') {
        return { label: 'Blocked by policy', tone: 'warning', pending: false, icon: 'warning' };
      }
      if (readiness.reason === 'not-configured') {
        return { label: 'Not configured', tone: 'neutral', pending: false, icon: 'info' };
      }
      return { label: 'Unsupported on device', tone: 'neutral', pending: false, icon: 'info' };
  }
}

function statusMessage(readiness: DeviceReadiness): string {
  switch (readiness.state) {
    case 'unavailable':
      if (readiness.reason === 'unsupported') {
        return 'On-device AI is unavailable in this browser or on this hardware.';
      }
      if (readiness.reason === 'not-configured') {
        return 'On-device AI is unavailable because no local model is configured in this session.';
      }
      return 'On-device AI is unavailable while current session settings restrict model access.';
    case 'downloadable':
      return 'On-device model needs a one-time local download before private AI replies can run.';
    case 'downloading':
      return 'Preparing on-device model locally…';
    case 'ready':
      return 'On-device model is ready for private local inference.';
    case 'error':
      return 'On-device model preparation did not complete. Your saved local data is unchanged.';
  }
}

export function DeviceStatus({
  readiness,
  deviceOnly,
  onPrepare,
  compact = false,
  className,
}: DeviceStatusProps) {
  const isActionableSetup =
    readiness.state === 'downloadable' || readiness.state === 'error';
  const canPrepare = !deviceOnly && Boolean(onPrepare) && isActionableSetup;
  const progress =
    readiness.state === 'downloading' &&
    typeof readiness.progress === 'number' &&
    Number.isFinite(readiness.progress) &&
    readiness.progress >= 0 &&
    readiness.progress <= 1
      ? readiness.progress
      : undefined;

  const pill = pillConfig(readiness);
  const classes = [
    'vl-card',
    'vl-section',
    'vl-status-card',
    compact ? 'vl-status-card--compact' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section
      aria-label="Device model"
      className={classes}
      data-readiness-state={readiness.state}
      data-compact={compact ? 'true' : undefined}
    >
      <div className="vl-status-card__header">
        <h3 className="vl-heading-card">On-device model readiness</h3>
        <UiStatusPill
          label={pill.label}
          tone={pill.tone}
          pending={pill.pending}
          icon={pill.icon}
        />
      </div>

      <p role="status">{statusMessage(readiness)}</p>

      {readiness.state === 'downloading' ? (
        <UiProgress
          label="Model preparation progress"
          value={progress}
          variant="bar"
        />
      ) : null}

      {readiness.state !== 'ready' ? (
        <p className="vl-text-meta">
          Local capture, notes, search, encrypted Vault, and deterministic spreadsheet math work
          without on-device AI.
        </p>
      ) : null}

      {isActionableSetup ? (
        <div className="vl-status-card__actions">
          <UiButton
            variant={readiness.state === 'error' ? 'outline' : 'secondary'}
            disabled={!canPrepare}
            onClick={canPrepare ? onPrepare : undefined}
          >
            {readiness.state === 'error' ? 'Retry preparation' : 'Prepare model'}
          </UiButton>
          {deviceOnly ? (
            <span className="vl-text-meta">
              Enable an authorized online setup session to download the model.
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
