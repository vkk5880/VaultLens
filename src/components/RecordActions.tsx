import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import { ChatPrivacyAction } from './ChatPrivacyAction';
import { UiButton, type UiIconName } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiTextInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill, type UiStatusTone } from './UiStatus';
import './vault.css';
import './knowledge.css';

export interface RecordPrivacySnapshot {
  id: string;
  revision: number;
  locked: boolean;
  pending: boolean;
  remoteCleanupPending: boolean;
}

export interface RecordActionsProps {
  record: NormalRecord;
  selectedPrivacy: RecordPrivacySnapshot | null;
  vaultMovesEnabled: boolean;
  moving: boolean;
  onRename?: ((title: string) => Promise<void>) | undefined;
  onAskInChat?: (() => void | Promise<void>) | undefined;
  onMoveToVault: () => Promise<void>;
  onDelete: () => Promise<void>;
}

const EGRESS_PILL_MAP: Record<
  NormalRecord['metadata']['policy']['egress'],
  { label: string; tone: UiStatusTone; icon: UiIconName }
> = {
  NEVER: { label: 'Device only', tone: 'privacy', icon: 'shield' },
  CIPHERTEXT_ONLY: { label: 'Encrypted transfer only', tone: 'vault', icon: 'lock' },
  APPROVED_CLOUD: { label: 'Reviewed cloud eligible', tone: 'cloud', icon: 'cloud' },
};

const ORIGIN_SUMMARY_MAP: Record<NormalRecord['metadata']['origin'], string> = {
  captured: 'Captured locally',
  derived: 'Derived locally',
};

export function RecordActions({
  record,
  selectedPrivacy,
  vaultMovesEnabled,
  moving,
  onRename,
  onAskInChat,
  onMoveToVault,
  onDelete,
}: RecordActionsProps) {
  const renameFormId = useId();
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState(record.payload.title);
  const [renameError, setRenameError] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [actionStatus, setActionStatus] = useState('');
  const moveFlightRef = useRef(false);

  useEffect(() => {
    setActionStatus('');
  }, [record.metadata.id]);

  const privacyValid =
    selectedPrivacy !== null &&
    selectedPrivacy.id === record.metadata.id &&
    selectedPrivacy.revision === record.metadata.revision;
  const policyBadge = EGRESS_PILL_MAP[record.metadata.policy.egress];
  const originLabel = ORIGIN_SUMMARY_MAP[record.metadata.origin];
  const deleteDisabled = moving || !privacyValid || submitting;

  function openRename() {
    setRenameValue(record.payload.title);
    setRenameError('');
    setActionStatus('');
    setRenameOpen(true);
  }

  function closeRename() {
    if (submitting) return;
    setRenameOpen(false);
    setRenameError('');
  }

  async function handleRenameSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!onRename || submitting) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError('Please enter a title.');
      return;
    }
    if (trimmed.length > 256) {
      setRenameError('Title must be 256 characters or fewer.');
      return;
    }
    setSubmitting(true);
    setRenameError('');
    try {
      await onRename(trimmed);
      setRenameOpen(false);
      setActionStatus('Chat title saved locally.');
    } catch {
      setRenameError('Unable to rename chat.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteConfirm() {
    if (deleteDisabled) return;
    setSubmitting(true);
    setDeleteError('');
    try {
      await onDelete();
      setDeleteOpen(false);
    } catch {
      setDeleteError('Delete failed or record changed.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGuardedMoveToVault() {
    if (
      moveFlightRef.current ||
      moving ||
      !vaultMovesEnabled ||
      !privacyValid ||
      selectedPrivacy.locked ||
      selectedPrivacy.pending
    ) {
      return;
    }
    moveFlightRef.current = true;
    try {
      await onMoveToVault();
    } finally {
      moveFlightRef.current = false;
    }
  }

  return (
    <section className="vl-card vl-record-actions" aria-label="Selected record actions">
      <div className="vl-record-actions__top">
        <div className="vl-record-actions__identity">
          <h3 className="vl-heading-card">{record.payload.title || 'Untitled'}</h3>
          <div className="vl-record-actions__pills">
            <UiStatusPill
              label={policyBadge.label}
              tone={policyBadge.tone}
              icon={policyBadge.icon}
            />
            <span className="vl-text-meta">{originLabel}</span>
          </div>
          <details className="vl-record-actions__details">
            <summary className="vl-text-meta vl-record-details__summary">
              Technical record details
            </summary>
            <p className="vl-text-meta">
              Revision {record.metadata.revision} · {record.metadata.policy.storage} ·{' '}
              {record.metadata.policy.egress} · {record.metadata.policy.sync} ·{' '}
              {record.metadata.origin}
            </p>
          </details>
        </div>

        <div className="vl-record-actions__buttons">
          {record.metadata.kind !== 'chat' && onAskInChat ? (
            <UiButton
              variant="outline"
              icon="chat"
              disabled={moving || submitting}
              onClick={() => void onAskInChat()}
            >
              Ask in chat
            </UiButton>
          ) : null}

          {record.metadata.kind === 'chat' && onRename ? (
            <UiButton
              variant="outline"
              icon="note"
              disabled={moving || submitting}
              onClick={openRename}
            >
              Rename chat
            </UiButton>
          ) : null}

          <UiButton
            variant="destructive"
            destructiveTone="subtle"
            icon="trash"
            disabled={deleteDisabled}
            onClick={() => {
              setDeleteError('');
              setActionStatus('');
              setDeleteOpen(true);
            }}
          >
            Delete selected record
          </UiButton>
        </div>
      </div>

      <ChatPrivacyAction
        locked={!privacyValid || selectedPrivacy.locked}
        enabled={vaultMovesEnabled}
        pending={moving || (privacyValid && selectedPrivacy.pending)}
        remoteCleanupPending={privacyValid ? selectedPrivacy.remoteCleanupPending : false}
        onMove={handleGuardedMoveToVault}
      />

      <p
        role="status"
        aria-live="polite"
        className={
          !privacyValid
            ? 'vl-vault-privacy-refresh'
            : actionStatus
              ? 'vl-text-meta vl-record-actions__status'
              : 'vl-vault-status--empty'
        }
      >
        {!privacyValid
          ? 'Privacy state unavailable or refreshing; move disabled.'
          : actionStatus}
      </p>

      <UiDialog
        open={renameOpen}
        onClose={closeRename}
        title="Rename chat"
        description="Choose a local chat title (1–256 characters)."
        closeDisabled={submitting}
        footer={
          <>
            <UiButton variant="outline" disabled={submitting} onClick={closeRename}>
              Cancel
            </UiButton>
            <UiButton
              type="submit"
              form={renameFormId}
              variant="primary"
              busy={submitting}
            >
              Save title
            </UiButton>
          </>
        }
      >
        <form id={renameFormId} onSubmit={event => void handleRenameSubmit(event)}>
          <UiTextInput
            label="Chat title"
            value={renameValue}
            error={renameError || undefined}
            maxLength={300}
            disabled={submitting}
            onChange={event => {
              setRenameValue(event.target.value);
              if (renameError) setRenameError('');
            }}
          />
        </form>
      </UiDialog>

      <UiDialog
        open={deleteOpen}
        onClose={() => {
          if (!submitting) setDeleteOpen(false);
        }}
        title="Delete selected record"
        description="This action removes the active local revision."
        closeDisabled={submitting}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={submitting}
              onClick={() => setDeleteOpen(false)}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="destructive"
              destructiveTone="solid"
              busy={submitting}
              onClick={() => void handleDeleteConfirm()}
            >
              Confirm delete
            </UiButton>
          </>
        }
      >
        <p>
          Deleting this record removes the current revision from local storage. Background
          search index or attachment blob cleanup may remain pending, and local deletion
          does not erase remote copies or earlier backups.
        </p>
        {deleteError ? <UiBanner tone="danger" message={deleteError} /> : null}
      </UiDialog>
    </section>
  );
}
