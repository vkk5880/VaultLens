import { useId } from 'react';
import { UiIcon } from './UiButton';
import { UiStatusPill } from './UiStatus';
import './ui-controls.css';
import './sync.css';

export interface SyncSettingsProps {
  releaseVerified: boolean;
  accountConnected?: boolean | undefined;
  normal: boolean;
  vault: boolean;
  busy: boolean;
  onChange: (tier: 'NORMAL' | 'VAULT', enabled: boolean) => void;
}

interface TierSwitchRowProps {
  label: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  busy: boolean;
  onToggle: (next: boolean) => void;
}

function TierSwitchRow({
  label,
  description,
  checked,
  disabled,
  busy,
  onToggle,
}: TierSwitchRowProps) {
  const inputId = useId();
  const labelId = `${inputId}-label`;
  const descId = `${inputId}-desc`;

  return (
    <div className="vl-switch">
      <label
        htmlFor={inputId}
        className={
          disabled ? 'vl-switch__row vl-switch__row--disabled' : 'vl-switch__row'
        }
      >
        <span className="vl-switch__text">
          <span id={labelId} className="vl-switch__label">
            {label}
          </span>
          <span id={descId} className="vl-switch__description">
            {description}
          </span>
        </span>

        <span className="vl-switch__control">
          {busy ? (
            <span className="vl-switch__pending" aria-hidden="true">
              <span className="vl-spinner" />
              <span>Updating…</span>
            </span>
          ) : null}
          <input
            id={inputId}
            type="checkbox"
            className="vl-switch__input"
            checked={checked}
            disabled={disabled}
            aria-busy={busy ? 'true' : undefined}
            aria-labelledby={labelId}
            aria-describedby={descId}
            onChange={event => {
              if (!disabled) {
                onToggle(event.currentTarget.checked);
              }
            }}
          />
          <span className="vl-switch__track" aria-hidden="true">
            <span className="vl-switch__thumb" />
          </span>
        </span>
      </label>
    </div>
  );
}

export function SyncSettings({
  releaseVerified,
  accountConnected,
  normal,
  vault,
  busy,
  onChange,
}: SyncSettingsProps) {
  const requiresSignIn = releaseVerified && accountConnected === false;
  const isDisabled = !releaseVerified || requiresSignIn || busy;

  const pillProps = !releaseVerified
    ? { tone: 'warning' as const, icon: 'lock' as const, label: 'Verification required' }
    : requiresSignIn
      ? { tone: 'neutral' as const, icon: 'cloud' as const, label: 'Sign in required' }
      : normal || vault
        ? { tone: 'vault' as const, icon: 'lock' as const, label: 'Ciphertext opt-in', pending: busy }
        : { tone: 'neutral' as const, icon: 'shield' as const, label: 'All tiers off' };

  const activeTiersLabel = [normal ? 'Normal' : null, vault ? 'Vault' : null]
    .filter((item): item is string => item !== null)
    .join(' + ');

  const statusClassName = !releaseVerified
    ? 'vl-sync-status vl-sync-status--warning'
    : requiresSignIn || activeTiersLabel
      ? 'vl-sync-status vl-sync-status--info'
      : 'vl-sync-status vl-sync-status--empty';

  return (
    <section aria-label="Encrypted sync" className="vl-card vl-sync-card">
      <div className="vl-sync-card__header">
        <h2 className="vl-heading-section">Encrypted sync</h2>
        <UiStatusPill {...pillProps} />
      </div>

      <p className="vl-sync-card__lead">
        Sync is optional and each tier requires separate permission. Ciphertext-only
        envelopes require separate local recovery material—a Google account alone
        cannot decrypt data. Local storage remains available when sync is off.
      </p>

      <div role="status" aria-live="polite" className={statusClassName}>
        {!releaseVerified ? (
          <>
            <UiIcon name="warning" size={18} />
            <span>Sync unavailable until recovery and security verification passes.</span>
          </>
        ) : requiresSignIn ? (
          <>
            <UiIcon name="cloud" size={18} />
            <span>
              Connect your Google account above to configure Normal and Vault encrypted sync
              tiers.
            </span>
          </>
        ) : activeTiersLabel ? (
          <>
            <UiIcon name="lock" size={18} />
            <span>Active encrypted sync tiers: {activeTiersLabel}.</span>
          </>
        ) : null}
      </div>

      <div className="vl-sync-tiers">
        <TierSwitchRow
          label="Normal chats and notes"
          description="Syncs Normal tier ciphertext envelopes only after explicit staging with your separate Normal recovery secret."
          checked={normal}
          disabled={isDisabled}
          busy={busy}
          onToggle={enabled => onChange('NORMAL', enabled)}
        />
        <TierSwitchRow
          label="Vault chats and notes"
          description="Syncs protected Vault ciphertext envelopes independently; signing in or enabling Normal sync never enables Vault sync."
          checked={vault}
          disabled={isDisabled}
          busy={busy}
          onToggle={enabled => onChange('VAULT', enabled)}
        />
      </div>

      <p className="vl-sync-card__footnote">
        Attachments remain strictly on this device. Disabling or revoking local sync is
        not confirmation of remote deletion.
      </p>
    </section>
  );
}
