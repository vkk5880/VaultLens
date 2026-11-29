import { useState } from 'react';
import type { LiveSpec } from '../core/policy/live-consent';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './settings.css';

export interface LiveConsentProps {
  spec: LiveSpec;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function LiveConsent({ spec, disabled, onConfirm, onCancel }: LiveConsentProps) {
  const [approved, setApproved] = useState(false);
  const maxSeconds = Math.floor(spec.durationMs / 1000);

  return (
    <section
      aria-label="Live session consent"
      className="vl-card vl-settings__card vl-live-consent"
    >
      <div className="vl-settings__card-header">
        <h3 className="vl-heading-card">Public or synthetic audio only</h3>
        <UiStatusPill label="Cloud audio review" tone="cloud" icon="cloud" />
      </div>

      <dl className="vl-settings__facts">
        <div className="vl-settings__fact-row">
          <dt>Cloud backend</dt>
          <dd>{spec.backend}</dd>
        </div>
        <div className="vl-settings__fact-row">
          <dt>Model</dt>
          <dd>{spec.model}</dd>
        </div>
        <div className="vl-settings__fact-row">
          <dt>Maximum session</dt>
          <dd className="vl-tabular">{maxSeconds} seconds (no automatic resume)</dd>
        </div>
        <div className="vl-settings__fact-row">
          <dt>Microphone default</dt>
          <dd>
            {spec.microphone
              ? 'Starts off · separate microphone enablement available once active'
              : 'General microphone capture is not enabled'}
          </dd>
        </div>
        <div className="vl-settings__fact-row">
          <dt>Session data cap</dt>
          <dd className="vl-tabular">
            {(spec.maxBytes / (1024 * 1024)).toFixed(1)} MiB · {spec.maxFrames} frames
          </dd>
        </div>
        <div className="vl-settings__fact-row">
          <dt>Tools</dt>
          <dd>{spec.tools.length ? spec.tools.join(', ') : 'None (audio only)'}</dd>
        </div>
      </dl>

      <p className="vl-settings__lead">
        Cloud audio will reach {spec.backend} using {spec.model}. This optional session may use
        provider quota; free access is not assumed.
      </p>

      <UiBanner
        tone="warning"
        title="Irreversible cloud audio transmission"
        message="No private speech, Vault data, or history is approved. Muting cannot recall transmitted audio."
      />

      <label className="vl-backup-check">
        <input
          type="checkbox"
          checked={approved}
          disabled={disabled}
          onChange={event => setApproved(event.target.checked)}
        />
        <span>I confirm the reviewed public or synthetic audio and this session scope.</span>
      </label>

      <div className="vl-settings__actions">
        <UiButton
          variant="primary"
          icon="cloud"
          disabled={disabled || !approved}
          onClick={() => {
            setApproved(false);
            onConfirm();
          }}
        >
          Start approved session
        </UiButton>
        <UiButton
          variant="outline"
          onClick={() => {
            setApproved(false);
            onCancel();
          }}
        >
          Cancel
        </UiButton>
      </div>
    </section>
  );
}
