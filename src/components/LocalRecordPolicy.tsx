import { useEffect, useState } from 'react';
import type { Policy } from '../core/contracts/domain';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { NormalRecord } from '../core/storage/schema';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiSelect } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './knowledge.css';

export interface LocalRecordPolicyProps {
  record: NormalRecord;
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  lockEpoch?: number | undefined;
}

const EGRESS_OPTIONS = [
  { value: 'NEVER', label: 'Private — Device only (no transfer)' },
  { value: 'CIPHERTEXT_ONLY', label: 'Encrypted cloud sync only (blocked from Cloud AI)' },
  { value: 'APPROVED_CLOUD', label: 'Allow Cloud AI (non-private record eligible for Gemini)' },
];

const SYNC_OPTIONS = [
  { value: 'NEVER', label: 'Not permitted (device only)' },
  { value: 'CIPHERTEXT_OPT_IN', label: 'Permit encrypted cloud sync' },
];

const EGRESS_LABELS: Record<Policy['egress'], string> = {
  NEVER: 'Private — Device only (no transfer)',
  CIPHERTEXT_ONLY: 'Encrypted cloud sync only (blocked from Cloud AI)',
  APPROVED_CLOUD: 'Allow Cloud AI (non-private record eligible for Gemini)',
};

const EGRESS_HELPER_TEXT: Record<Policy['egress'], string> = {
  NEVER: 'Local RAG only — blocked from Cloud AI and encrypted cloud sync.',
  CIPHERTEXT_ONLY: 'Encrypted cloud sync only — blocked from Cloud AI.',
  APPROVED_CLOUD: 'Non-private record allowed for direct Cloud Gemini RAG answers.',
};

const SYNC_LABELS: Record<Policy['sync'], string> = {
  NEVER: 'Not permitted (device only)',
  CIPHERTEXT_OPT_IN: 'Permit encrypted cloud sync',
};

export function LocalRecordPolicy({
  record,
  workspace,
  onChanged,
  lockEpoch = 0,
}: LocalRecordPolicyProps) {
  const policy = record.metadata.policy;
  const [egress, setEgress] = useState<Policy['egress']>(policy.egress);
  const [sync, setSync] = useState<Policy['sync']>(policy.sync);
  const [publicConfirmed, setPublicConfirmed] = useState(false);
  const [syncConfirmed, setSyncConfirmed] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    setEgress(policy.egress);
    setSync(policy.sync);
    setPublicConfirmed(false);
    setSyncConfirmed(false);
    setConfirmOpen(false);
    setError('');
  }, [
    record.metadata.id,
    record.metadata.revision,
    policy.version,
    policy.egress,
    policy.sync,
    lockEpoch,
  ]);

  useEffect(() => {
    setStatus('');
  }, [record.metadata.id, lockEpoch]);

  const publicChange = egress === 'APPROVED_CLOUD' && policy.egress !== 'APPROVED_CLOUD';
  const syncChange = sync === 'CIPHERTEXT_OPT_IN' && policy.sync !== 'CIPHERTEXT_OPT_IN';
  const changed = egress !== policy.egress || sync !== policy.sync;
  const canApply =
    changed &&
    (!publicChange || publicConfirmed) &&
    (!syncChange || syncConfirmed) &&
    !busy;

  function resetDraftPolicy() {
    if (busy) return;
    setEgress(policy.egress);
    setSync(policy.sync);
    setPublicConfirmed(false);
    setSyncConfirmed(false);
    setError('');
    setStatus('');
  }

  async function applyPolicyChange() {
    if (!canApply) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await workspace.changePolicy(
        record.metadata.id,
        record.metadata.revision,
        policy.version,
        { egress, sync },
        {
          confirmed: true,
          independentPublic: publicConfirmed,
          ciphertextOptIn: syncConfirmed,
        },
      );
      setConfirmOpen(false);
      await onChanged();
      setStatus('Privacy permission updated.');
    } catch {
      setConfirmOpen(false);
      setError('Permission change denied or record changed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="vl-card vl-record-policy" aria-label="Record privacy">
      <fieldset disabled={busy} className="vl-record-policy__fieldset">
        <legend className="vl-sr-only">Record privacy</legend>
        <div className="vl-record-policy__header">
          <h3 className="vl-heading-card">Record privacy</h3>
          <UiStatusPill
            tone={
              policy.egress === 'NEVER'
                ? 'privacy'
                : policy.egress === 'CIPHERTEXT_ONLY'
                  ? 'vault'
                  : 'cloud'
            }
            label={`Policy v${policy.version} (rev ${record.metadata.revision})`}
          />
        </div>

        <div className="vl-record-policy__grid">
          <UiSelect
            label="Allowed transfer"
            value={egress}
            options={EGRESS_OPTIONS}
            helperText={EGRESS_HELPER_TEXT[egress]}
            onChange={event => {
              const value = event.target.value;
              if (
                value !== 'NEVER' &&
                value !== 'CIPHERTEXT_ONLY' &&
                value !== 'APPROVED_CLOUD'
              ) {
                return;
              }
              setEgress(value);
              setPublicConfirmed(false);
              setSyncConfirmed(false);
              setError('');
              setStatus('');
              if (value === 'NEVER') {
                setSync('NEVER');
              }
            }}
          />

          <UiSelect
            label="Encrypted sync permission"
            disabled={egress === 'NEVER' || busy}
            value={sync}
            options={SYNC_OPTIONS}
            helperText={
              egress === 'NEVER'
                ? 'Disabled while Allowed transfer is set to Device only.'
                : undefined
            }
            onChange={event => {
              const value = event.target.value;
              if (value === 'NEVER' || value === 'CIPHERTEXT_OPT_IN') {
                setSync(value);
                setSyncConfirmed(false);
                setError('');
                setStatus('');
              }
            }}
          />
        </div>

        {publicChange ? (
          <label className="vl-record-policy__check">
            <input
              type="checkbox"
              checked={publicConfirmed}
              onChange={event => setPublicConfirmed(event.target.checked)}
            />
            <span>
              This complete record and its sources are independently public or synthetic,
              nonpersonal and nonconfidential.
            </span>
          </label>
        ) : null}

        {syncChange ? (
          <label className="vl-record-policy__check">
            <input
              type="checkbox"
              checked={syncConfirmed}
              onChange={event => setSyncConfirmed(event.target.checked)}
            />
            <span>
              I explicitly permit encrypted sync for this record, subject to separate account
              and encryption setup.
            </span>
          </label>
        ) : null}

        <p className="vl-text-meta">
          Allow Cloud AI lets Gemini answer questions directly from this non-private record. Keep
          private records on Device only or move sensitive secrets to the Encrypted Vault.
        </p>
        <p className="vl-text-meta">
          Changing permissions does not send data, enable sync, or turn off global Device Only.
          Every cloud request still requires review.
        </p>

        {error ? <UiBanner tone="danger" message={error} /> : null}

        <div className="vl-record-policy__actions">
          <UiButton
            variant="outline"
            icon="shield"
            disabled={!canApply}
            onClick={() => {
              if (canApply) setConfirmOpen(true);
            }}
          >
            Apply reviewed permission
          </UiButton>
          {changed && !busy ? (
            <UiButton
              type="button"
              variant="ghost"
              icon="close"
              onClick={resetDraftPolicy}
            >
              Reset selection
            </UiButton>
          ) : null}
          <p role="status" aria-live="polite" className="vl-text-meta">
            {status}
          </p>
        </div>
      </fieldset>

      <UiDialog
        open={confirmOpen}
        onClose={() => {
          if (!busy) setConfirmOpen(false);
        }}
        title="Confirm record privacy change"
        description={`Change privacy permission for exact saved Revision ${record.metadata.revision}?`}
        closeDisabled={busy}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={busy}
              onClick={() => setConfirmOpen(false)}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              busy={busy}
              disabled={busy}
              onClick={() => void applyPolicyChange()}
            >
              Confirm permission change
            </UiButton>
          </>
        }
      >
        <div className="vl-record-policy__summary">
          <p>
            <strong>Allowed transfer:</strong> {EGRESS_LABELS[egress]}
          </p>
          <p>
            <strong>Encrypted sync permission:</strong> {SYNC_LABELS[sync]}
          </p>
          <p className="vl-text-meta">
            This updates local record metadata and advances Revision {record.metadata.revision} to{' '}
            {record.metadata.revision + 1}. No data is transmitted or uploaded.
          </p>
        </div>
      </UiDialog>
    </section>
  );
}
