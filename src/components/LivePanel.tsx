import type { LiveState } from '../core/ai/live-session';
import { UiButton, type UiIconName } from './UiButton';
import { UiStatusPill, type UiStatusTone } from './UiStatus';
import './settings.css';

export interface LivePanelProps {
  state?: LiveState | undefined;
  onStop?: (() => void) | undefined;
  onStart?: (() => void) | undefined;
  startDisabled?: boolean | undefined;
  onToggleMic?: ((enabled: boolean) => void) | undefined;
  micActive?: boolean | undefined;
  model?: string | undefined;
  statusDetail?: string | undefined;
}

function liveStatePill(state: LiveState): {
  tone: UiStatusTone;
  pending: boolean;
  icon: UiIconName;
} {
  switch (state) {
    case 'ACTIVE':
      return { tone: 'cloud', pending: false, icon: 'cloud' };
    case 'CONSENT':
      return { tone: 'cloud', pending: true, icon: 'cloud' };
    case 'CONNECTING':
    case 'STOPPING':
      return { tone: 'warning', pending: true, icon: 'refresh' };
    case 'ERROR':
      return { tone: 'danger', pending: false, icon: 'warning' };
    case 'IDLE':
    case 'CLOSED':
    default:
      return { tone: 'neutral', pending: false, icon: 'info' };
  }
}

export function LivePanel({
  state = 'IDLE',
  onStop,
  onStart,
  startDisabled = false,
  onToggleMic,
  micActive = false,
  model,
  statusDetail,
}: LivePanelProps) {
  const active = state === 'CONNECTING' || state === 'ACTIVE' || state === 'STOPPING';
  const canStart = Boolean(onStart) && (state === 'IDLE' || state === 'CLOSED' || state === 'ERROR');
  const pill = liveStatePill(state);

  return (
    <section
      aria-label="Gemini Live"
      className="vl-card vl-settings__card vl-live-panel"
    >
      <div className="vl-settings__card-header">
        <h3 className="vl-heading-card">Gemini Live (optional)</h3>
        {!onStop ? (
          <UiStatusPill label="Gated off" tone="warning" icon="cloud" />
        ) : (
          <UiStatusPill
            label={state}
            tone={pill.tone}
            pending={pill.pending}
            icon={pill.icon}
          />
        )}
      </div>

      {!onStop ? (
        <p className="vl-settings__lead">
          Disabled: approved audio transport, tool response, and browser teardown evidence are
          required before activation. Use local text or verified local speech instead.
        </p>
      ) : (
        <>
          <div className="vl-live-panel__status">
            <span
              className={state === 'ACTIVE' ? 'vl-live-dot vl-live-dot--active' : 'vl-live-dot'}
              aria-hidden="true"
            />
            <p role="status" className="vl-live-panel__status-text">
              {state} ·{' '}
              {micActive && state === 'ACTIVE'
                ? 'microphone live (tap Mute to stop capture)'
                : 'microphone off unless separately authorized'}
              {model ? ` · ${model}` : ''}
            </p>
          </div>
          {statusDetail ? <p className="vl-settings__lead">{statusDetail}</p> : null}
          {(active || canStart) && (
            <div className="vl-settings__actions">
              {canStart && onStart ? (
                <UiButton
                  variant="primary"
                  icon="cloud"
                  disabled={startDisabled}
                  onClick={onStart}
                >
                  Start Live session
                </UiButton>
              ) : null}
              {state === 'ACTIVE' && onToggleMic ? (
                <UiButton
                  variant={micActive ? 'secondary' : 'outline'}
                  icon="mic"
                  aria-pressed={micActive}
                  onClick={() => onToggleMic(!micActive)}
                >
                  {micActive ? 'Mute microphone' : 'Enable microphone'}
                </UiButton>
              ) : null}
              {active && (
                <UiButton variant="destructive" icon="stop" onClick={onStop}>
                  Stop Live session
                </UiButton>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
