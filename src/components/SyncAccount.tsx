import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './sync.css';

export interface SyncAccountProps {
  enabled: boolean;
  selected: boolean;
  pending: boolean;
  outcome: 'selected' | 'cancelled' | 'collision' | 'unavailable' | null;
  accountLabel?: string | null | undefined;
  onSelect(): Promise<void>;
  onDisconnect(): Promise<void>;
}

export function SyncAccount({
  enabled,
  selected,
  pending,
  outcome,
  accountLabel,
  onSelect,
  onDisconnect,
}: SyncAccountProps) {
  const pillProps = selected
    ? { tone: 'cloud' as const, icon: 'cloud' as const, label: 'Account connected', pending }
    : !enabled
      ? { tone: 'neutral' as const, icon: 'lock' as const, label: 'Release gate closed' }
      : { tone: 'neutral' as const, icon: 'shield' as const, label: 'Local only' };

  return (
    <section aria-label="Optional sync account" className="vl-card vl-sync-card">
      <div className="vl-sync-card__header">
        <h2 className="vl-heading-section">Optional sync account</h2>
        <UiStatusPill {...pillProps} />
      </div>

      <p className="vl-sync-card__lead">
        Local use never requires an account. Signing in with Google scopes an isolated
        account session only and never opts in to record upload.
      </p>

      {selected ? (
        <p className="vl-sync-account-identity">
          {accountLabel
            ? `Signed in as ${accountLabel}. Select sync tiers below to stage or sync ciphertext.`
            : 'Google account session active. Enable Normal or Vault sync below when ready.'}
        </p>
      ) : null}

      <div className="vl-sync-card__actions">
        {!selected ? (
          <UiButton
            variant="secondary"
            icon="cloud"
            busy={pending}
            disabled={!enabled || pending}
            onClick={() => {
              void onSelect().catch(() => {});
            }}
          >
            Select Google account
          </UiButton>
        ) : (
          <UiButton
            variant="outline"
            busy={pending}
            disabled={pending}
            onClick={() => {
              void onDisconnect().catch(() => {});
            }}
          >
            Disconnect account
          </UiButton>
        )}
      </div>

      {outcome === 'collision' ? (
        <UiBanner
          tone="danger"
          title="Account collision blocked"
          message="Account collision. Neither account was merged or migrated."
        />
      ) : null}

      {outcome === 'cancelled' ? (
        <UiBanner
          tone="info"
          message="Account selection cancelled. Local workspace remains unchanged."
        />
      ) : null}

      {outcome === 'unavailable' ? (
        <UiBanner
          tone="warning"
          message="Account selection unavailable."
        />
      ) : null}

      {!enabled ? (
        <UiBanner
          tone="warning"
          message="Online account selection is disabled until the sync release gate passes."
        />
      ) : null}
    </section>
  );
}
