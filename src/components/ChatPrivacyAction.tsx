import { useEffect, useRef, useState } from 'react';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './vault.css';

export interface ChatPrivacyActionProps {
  locked: boolean;
  enabled: boolean;
  pending: boolean;
  onMove(): Promise<void>;
  remoteCleanupPending: boolean;
}

export function ChatPrivacyAction({
  locked,
  enabled,
  pending,
  onMove,
  remoteCleanupPending,
}: ChatPrivacyActionProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [moveError, setMoveError] = useState('');
  const flightRef = useRef(false);

  const isBusy = pending || submitting;
  const moveDisabled = locked || !enabled || isBusy;

  useEffect(() => {
    if ((locked || !enabled) && !flightRef.current) {
      setConfirmOpen(false);
      setMoveError('');
    }
  }, [locked, enabled]);

  async function handleConfirmMove() {
    if (flightRef.current || locked || !enabled || pending) return;
    flightRef.current = true;
    setSubmitting(true);
    setMoveError('');
    try {
      await onMove();
      setConfirmOpen(false);
    } catch {
      setMoveError('Vault move could not be completed. Verify that Vault is unlocked and try again.');
    } finally {
      flightRef.current = false;
      setSubmitting(false);
    }
  }

  function closeDialog() {
    if (flightRef.current || submitting) return;
    setConfirmOpen(false);
    setMoveError('');
  }

  const statusPill = isBusy ? (
    <UiStatusPill
      tone="warning"
      pending={true}
      label="Move pending"
    />
  ) : !enabled ? (
    <UiStatusPill
      tone="warning"
      icon="warning"
      label="Cleanup verification required"
    />
  ) : locked ? (
    <UiStatusPill
      tone="neutral"
      icon="lock"
      label="Vault locked — unlock Vault to move"
    />
  ) : (
    <UiStatusPill
      tone="vault"
      icon="unlock"
      label="Encrypted local Vault ready"
    />
  );

  const liveAnnouncement = remoteCleanupPending
    ? 'Remote cleanup pending; previous copies are not yet confirmed deleted.'
    : pending
      ? 'Vault move pending; background cleanup is not yet complete.'
      : '';

  return (
    <div className="vl-vault-move-panel">
      <div className="vl-vault-move-row">
        {statusPill}
        <UiButton
          variant="outline"
          icon="lock"
          busy={isBusy}
          disabled={moveDisabled}
          onClick={() => {
            if (moveDisabled) return;
            setMoveError('');
            setConfirmOpen(true);
          }}
        >
          {isBusy ? 'Move pending' : 'Move to Vault'}
        </UiButton>
      </div>

      {pending ? (
        <UiBanner
          tone="warning"
          icon="refresh"
          message="Move pending — Normal record is fenced while encrypted Vault commit or local cleanup finishes."
        />
      ) : null}

      {!enabled ? (
        <UiBanner
          tone="warning"
          icon="warning"
          message="Vault moves unavailable until storage cleanup is verified."
        />
      ) : null}

      {remoteCleanupPending ? (
        <UiBanner
          tone="warning"
          icon="warning"
          message="Remote cleanup pending; previous copies are not yet confirmed deleted."
        />
      ) : null}

      <div
        role="status"
        aria-live="polite"
        className="vl-vault-status--empty"
      >
        {liveAnnouncement}
      </div>

      <UiDialog
        open={confirmOpen}
        onClose={closeDialog}
        title="Move record to Vault"
        description="Review the destination, prerequisites, and local cleanup consequences before moving."
        closeDisabled={submitting}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={submitting}
              onClick={closeDialog}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="lock"
              busy={submitting}
              disabled={moveDisabled}
              onClick={() => void handleConfirmMove()}
            >
              Confirm move to Vault
            </UiButton>
          </>
        }
      >
        <dl className="vl-vault-move-dialog-list">
          <div className="vl-vault-move-dialog-item">
            <dt className="vl-vault-move-dialog-term">Destination</dt>
            <dd className="vl-vault-move-dialog-desc">
              Encrypted local Vault on this device.
            </dd>
          </div>
          <div className="vl-vault-move-dialog-item">
            <dt className="vl-vault-move-dialog-term">Prerequisite</dt>
            <dd className="vl-vault-move-dialog-desc">
              Unlocked Vault session in this tab and verified local storage cleanup.
            </dd>
          </div>
          <div className="vl-vault-move-dialog-item">
            <dt className="vl-vault-move-dialog-term">Consequence</dt>
            <dd className="vl-vault-move-dialog-desc">
              The Normal record is fenced immediately; background search index or attachment
              blob cleanup may remain pending, and prior remote copies or backups are not erased.
            </dd>
          </div>
        </dl>
        {moveError ? <UiBanner tone="danger" message={moveError} /> : null}
      </UiDialog>
    </div>
  );
}
