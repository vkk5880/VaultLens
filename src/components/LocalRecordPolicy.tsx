import { useEffect, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import {
  policyFromTwoAxis,
  twoAxisFromPolicy,
  type AiAccessMode,
  type CloudSyncMode,
} from '../core/policy/server-models-and-privacy';
import type { NormalRecord } from '../core/storage/schema';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiSelect } from './UiField';
import { UiStatusPill } from './UiStatus';
import './knowledge.css';

export interface LocalRecordPolicyProps {
  record: NormalRecord;
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  lockEpoch?: number | undefined;
}

const AI_ACCESS_OPTIONS: ReadonlyArray<{ value: AiAccessMode; label: string }> = [
  { value: 'NANO_ONLY', label: 'Only Nano 4 / Device AI — Local RAG only, never sent to Cloud AI' },
  { value: 'ANY_MODEL', label: 'Allow Any Model — Accessible to Nano 4 & Cloud AI' },
];

const AI_ACCESS_HELPER_TEXT: Record<AiAccessMode, string> = {
  NANO_ONLY: 'Local RAG only — never sent to Cloud AI models, even when Cloud Sync is enabled.',
  ANY_MODEL: 'Accessible to both Gemini Nano 4 on-device and Cloud AI RAG.',
};

const CLOUD_SYNC_OPTIONS: ReadonlyArray<{ value: CloudSyncMode; label: string }> = [
  { value: 'LOCAL_ONLY', label: 'Local only — Do not upload to Cloud Sync' },
  {
    value: 'ENCRYPTED_CLOUD',
    label: 'Encrypted Cloud Sync — Upload AES-256-GCM ciphertext when Sync is active',
  },
];

const CLOUD_SYNC_HELPER_TEXT: Record<CloudSyncMode, string> = {
  LOCAL_ONLY: 'Stays strictly on this device — never uploaded to Cloud Sync.',
  ENCRYPTED_CLOUD:
    'Independent of AI access: uploads AES-256-GCM encrypted ciphertext when Sync is active.',
};

export function LocalRecordPolicy({
  record,
  workspace,
  onChanged,
  lockEpoch = 0,
}: LocalRecordPolicyProps) {
  const policy = record.metadata.policy;
  const initialTwoAxis = twoAxisFromPolicy(policy);
  const [aiAccess, setAiAccess] = useState<AiAccessMode>(initialTwoAxis.aiAccess);
  const [syncMode, setSyncMode] = useState<CloudSyncMode>(initialTwoAxis.syncMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');

  useEffect(() => {
    const synced = twoAxisFromPolicy(policy);
    setAiAccess(synced.aiAccess);
    setSyncMode(synced.syncMode);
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

  const nextPolicy = policyFromTwoAxis(aiAccess, syncMode);
  const changed = nextPolicy.egress !== policy.egress || nextPolicy.sync !== policy.sync;
  const canApply = changed && !busy;

  function resetDraftPolicy() {
    if (busy) return;
    const synced = twoAxisFromPolicy(policy);
    setAiAccess(synced.aiAccess);
    setSyncMode(synced.syncMode);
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
        nextPolicy,
        {
          confirmed: true,
          independentPublic: nextPolicy.egress === 'APPROVED_CLOUD',
          ciphertextOptIn: nextPolicy.sync === 'CIPHERTEXT_OPT_IN',
        },
      );
      await onChanged();
      setStatus('Privacy & sync updated.');
    } catch {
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
              policy.egress === 'APPROVED_CLOUD'
                ? 'cloud'
                : policy.egress === 'CIPHERTEXT_ONLY' || policy.sync === 'CIPHERTEXT_OPT_IN'
                  ? 'vault'
                  : 'privacy'
            }
            label={`Policy v${policy.version} (rev ${record.metadata.revision})`}
          />
        </div>

        <div className="vl-record-policy__grid">
          <UiSelect
            label="AI Model Access"
            value={aiAccess}
            options={AI_ACCESS_OPTIONS}
            helperText={AI_ACCESS_HELPER_TEXT[aiAccess]}
            onChange={event => {
              const value = event.target.value;
              if (value !== 'NANO_ONLY' && value !== 'ANY_MODEL') return;
              setAiAccess(value);
              setError('');
              setStatus('');
            }}
          />

          <UiSelect
            label="Cloud Sync for this item"
            value={syncMode}
            options={CLOUD_SYNC_OPTIONS}
            helperText={CLOUD_SYNC_HELPER_TEXT[syncMode]}
            onChange={event => {
              const value = event.target.value;
              if (value !== 'LOCAL_ONLY' && value !== 'ENCRYPTED_CLOUD') return;
              setSyncMode(value);
              setError('');
              setStatus('');
            }}
          />
        </div>

        <p className="vl-text-meta">
          AI Model Access and Cloud Sync are independent: you can keep a record on Only Nano 4 /
          Device AI while enabling Encrypted Cloud Sync, or keep any item Local only.
        </p>
        <p className="vl-text-meta">
          Saving updates local record metadata and advances Revision {record.metadata.revision} to{' '}
          {record.metadata.revision + 1}. No data is transmitted immediately.
        </p>

        {error ? <UiBanner tone="danger" message={error} /> : null}

        <div className="vl-record-policy__actions">
          <UiButton
            type="button"
            variant="primary"
            icon="shield"
            busy={busy}
            disabled={!canApply}
            onClick={() => void applyPolicyChange()}
          >
            Save privacy & sync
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
    </section>
  );
}
