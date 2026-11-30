import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { VaultRecord } from '../core/crypto/vault-repository';
import type { VaultWorkspace } from '../core/knowledge/vault-workspace';
import { UiButton, UiIcon } from './UiButton';
import type { UiIconName } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiPasswordInput, UiSelect, UiTextarea, UiTextInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import { assessPassphraseStrength, utf8ByteLength } from './VaultDrawer';
import './vault.css';

type VaultListItem = Awaited<ReturnType<VaultWorkspace['list']>>[number];

type PendingVaultAction =
  | { kind: 'reveal-secret'; item: VaultListItem }
  | { kind: 'preview-attachment'; recordId: string; attachmentId: string }
  | { kind: 'stage-sync'; id: string; revision: number }
  | {
      kind: 'backup-permission';
      id: string;
      revision: number;
      enabled: boolean;
      isSecret: boolean;
    }
  | { kind: 'move-normal'; id: string; revision: number }
  | { kind: 'delete-record'; id: string; revision: number };

export interface VaultAskTarget {
  readonly id: string;
  readonly title: string;
  readonly kind: VaultRecord['metadata']['kind'];
  readonly text: string;
}

export interface VaultRecordsProps {
  vault: VaultWorkspace;
  moveEnabled: boolean;
  onReverse: (id: string, rev: number) => Promise<void>;
  onResume: () => Promise<void>;
  syncEnabled: boolean;
  onSync: (id: string, rev: number) => Promise<void>;
  onStatus?: ((message: string) => void) | undefined;
  onPasswordOutcome?: ((outcome: 'success' | 'error') => void) | undefined;
  onAskLocalAI?: ((target: VaultAskTarget) => void) | undefined;
  onAskCloudAI?: ((target: VaultAskTarget) => void) | undefined;
}

const NOOP_SUBSCRIBE = () => () => {};
const MAX_VAULT_ATTACHMENT_BYTES = 15 * 1024 * 1024;

const KIND_ICONS: Record<string, UiIconName> = {
  note: 'note',
  chat: 'chat',
  secret: 'lock',
  document: 'document',
};

function iconForKind(kind: string): UiIconName {
  return KIND_ICONS[kind] ?? 'note';
}

function isPreviewableMime(mime: string | null): boolean {
  return (
    mime !== null &&
    (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml')
  );
}

function describeVaultError(err: unknown): string {
  const code = err instanceof Error ? err.message : '';
  switch (code) {
    case 'QUOTA':
    case 'STORAGE_FULL':
      return 'Encrypted storage limit reached or item exceeds the maximum allowed size.';
    case 'CONFLICT':
      return 'This record changed since it was opened. Select it again and retry.';
    case 'BLOB_DAMAGED':
      return 'Encrypted attachment integrity verification failed.';
    case 'INVALID_INPUT':
      return 'Check your input and try again.';
    case 'CLEANUP_PENDING':
      return 'Another protected record depends on this item. Update or remove dependent records first.';
    default:
      return 'Protected operation could not be completed. Unlock again if the session changed.';
  }
}

export function VaultRecords({
  vault,
  moveEnabled,
  onReverse,
  onResume,
  syncEnabled,
  onSync,
  onStatus,
  onPasswordOutcome,
  onAskLocalAI,
  onAskCloudAI,
}: VaultRecordsProps) {
  const view = useSyncExternalStore(
    typeof vault.subscribe === 'function' ? vault.subscribe : NOOP_SUBSCRIBE,
    vault.snapshot,
    vault.snapshot,
  );

  const [items, setItems] = useState<VaultListItem[]>([]);
  const [selected, setSelected] = useState<VaultRecord | null>(null);
  const [kind, setKind] = useState<'note' | 'chat' | 'secret'>('note');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [oldPassword, setOld] = useState('');
  const [nextPassword, setNext] = useState('');
  const [passwordOpen, setPasswordOpen] = useState(false);
  const [preview, setPreview] = useState('');
  const [pendingAction, setPendingAction] = useState<PendingVaultAction | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const contentId = useId();
  const passwordSectionId = useId();
  const generation = useRef(0);
  const active = useRef(false);

  const current = useCallback(
    (ticket: number) => {
      const snap = vault.snapshot();
      return active.current && generation.current === ticket && snap.unlocked && !snap.pending;
    },
    [vault],
  );

  const clearTransientSensitive = useCallback(() => {
    setOld('');
    setNext('');
    setPreview('');
    setPendingAction(null);
  }, []);

  const clear = useCallback(() => {
    setSelected(null);
    setKind('note');
    setTitle('');
    setText('');
    setErrorMessage('');
    clearTransientSensitive();
  }, [clearTransientSensitive]);

  useEffect(() => {
    if (!view.unlocked || view.pending) {
      generation.current++;
      setItems([]);
      clear();
      setPasswordOpen(false);
      setBusy(false);
      return;
    }
    active.current = true;
    const ticket = ++generation.current;
    void vault
      .list()
      .then(rows => {
        if (current(ticket)) setItems(rows);
      })
      .catch(err => {
        if (current(ticket)) setErrorMessage(describeVaultError(err));
      });
    return () => {
      active.current = false;
      generation.current++;
    };
  }, [vault, view.unlocked, view.pending, clear, current]);

  const execute = async (work: () => Promise<void>, refresh = false) => {
    const ticket = ++generation.current;
    setBusy(true);
    setErrorMessage('');
    try {
      await work();
      if (refresh && current(ticket)) {
        const rows = await vault.list();
        if (current(ticket)) setItems(rows);
      }
    } catch (err) {
      if (current(ticket)) setErrorMessage(describeVaultError(err));
    } finally {
      if (current(ticket)) setBusy(false);
    }
  };

  const revealItem = (item: VaultListItem, confirmedSecret: boolean) => {
    clear();
    void execute(async () => {
      const ticket = generation.current;
      const value = await vault.reveal(item.id, confirmedSecret);
      if (current(ticket)) {
        setSelected(value);
        setTitle(value.payload.title);
        setText(value.metadata.kind === 'chat' ? '' : value.payload.fields.text);
      }
    });
  };

  const handleSelectItem = (item: VaultListItem) => {
    setErrorMessage('');
    clearTransientSensitive();
    if (item.kind === 'secret') {
      setPendingAction({ kind: 'reveal-secret', item });
      return;
    }
    revealItem(item, false);
  };

  const closePendingDialog = () => {
    if (busy) return;
    clearTransientSensitive();
  };

  if (!view.unlocked || view.pending) {
    return null;
  }

  const isDocument = selected?.metadata.kind === 'document';
  const isChat = selected?.metadata.kind === 'chat';
  const isSecret = selected?.metadata.kind === 'secret' || (!selected && kind === 'secret');
  const policyLockedForEdit = Boolean(
    selected &&
      (selected.metadata.policy.egress !== 'NEVER' ||
        selected.metadata.policy.sync !== 'NEVER'),
  );
  const canMoveToNormal = Boolean(
    selected &&
      selected.metadata.kind !== 'secret' &&
      moveEnabled &&
      selected.metadata.lineage.length === 0 &&
      selected.metadata.policy.sync === 'NEVER',
  );
  const canStageSync = Boolean(
    selected &&
      ['note', 'chat'].includes(selected.metadata.kind) &&
      syncEnabled &&
      selected.metadata.lineage.length === 0 &&
      selected.metadata.policy.sync === 'NEVER',
  );

  const attachmentIds =
    selected?.metadata.kind === 'document' &&
    isPreviewableMime(selected.payload.mime) &&
    Array.isArray(selected.payload.fields.attachmentIds)
      ? selected.payload.fields.attachmentIds.filter(
          (id): id is string => typeof id === 'string',
        )
      : [];

  const nextPasswordStrength =
    passwordOpen && nextPassword.length > 0
      ? assessPassphraseStrength(nextPassword)
      : null;

  return (
    <div className="vl-vault-workspace">
      <UiBanner
        tone="vault"
        icon="shield"
        message="Vault records stay encrypted at rest on this device. Browser extensions or compromised application code can access unlocked content, and memory clearing is best effort."
      />

      {errorMessage ? <UiBanner tone="danger" message={errorMessage} /> : null}

      <div className="vl-vault-browser">
        <div className="vl-card vl-vault-list-pane">
          <div className="vl-vault-pane-header">
            <h3 className="vl-heading-card">Protected records</h3>
          </div>

          <div className="vl-vault-toolbar">
            <UiButton
              variant="secondary"
              icon="plus"
              block
              disabled={busy}
              onClick={() => {
                clear();
                onStatus?.('');
              }}
            >
              New protected record
            </UiButton>

            <label
              className={
                busy
                  ? 'vl-vault-file-label vl-vault-file-label--disabled'
                  : 'vl-vault-file-label'
              }
            >
              <UiIcon name="document" size={18} />
              <span>Store encrypted attachment</span>
              <input
                type="file"
                className="vl-vault-file-input"
                disabled={busy}
                onChange={event => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = '';
                  clearTransientSensitive();
                  if (!file) return;
                  if (file.size < 1) {
                    setErrorMessage('Cannot store an empty (0-byte) file.');
                    return;
                  }
                  if (file.size > MAX_VAULT_ATTACHMENT_BYTES) {
                    setErrorMessage('File exceeds the 15 MB encrypted attachment limit.');
                    return;
                  }
                  if (file.name.length > 256) {
                    setErrorMessage('File name must be 256 characters or fewer.');
                    return;
                  }
                  void execute(async () => {
                    await vault.captureDocument(file);
                    onStatus?.('Encrypted attachment stored locally.');
                  }, true);
                }}
              />
            </label>

            <UiButton
              variant="outline"
              icon="refresh"
              block
              disabled={busy || !moveEnabled}
              onClick={() => {
                clearTransientSensitive();
                void execute(onResume, true);
              }}
            >
              Resume pending Vault moves
            </UiButton>
          </div>

          {items.length === 0 ? (
            <p className="vl-vault-empty">No protected records in this Vault yet.</p>
          ) : (
            <ul className="vl-vault-list" aria-label="Protected records">
              {items.map(item => {
                const isSelected = selected?.metadata.id === item.id;
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      disabled={busy}
                      aria-current={isSelected ? 'true' : undefined}
                      className={
                        isSelected ? 'vl-vault-item vl-selected' : 'vl-vault-item'
                      }
                      onClick={() => handleSelectItem(item)}
                    >
                      <span className="vl-vault-item__main">
                        <UiIcon name={iconForKind(item.kind)} size={16} />
                        <span>{item.title || 'Untitled'}</span>
                      </span>
                      <span className="vl-vault-item__kind"> ({item.kind})</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="vl-vault-detail-pane">
          <div className="vl-card vl-vault-editor-card">
            <div className="vl-vault-pane-header">
              <h3 className="vl-heading-card">
                {selected ? selected.payload.title || 'Untitled' : 'New protected record'}
              </h3>
              {selected ? (
                <div className="vl-vault-detail-header-actions">
                  <UiStatusPill
                    tone="vault"
                    icon={iconForKind(selected.metadata.kind)}
                    label={selected.metadata.kind}
                  />
                  <UiButton
                    variant="ghost"
                    icon="eye-off"
                    disabled={busy}
                    onClick={clear}
                  >
                    Hide &amp; close
                  </UiButton>
                </div>
              ) : null}
            </div>

            <form
              className="vl-vault-form"
              onSubmit={event => {
                event.preventDefault();
                if (busy || isDocument || policyLockedForEdit) return;
                const value = selected;
                const name = title;
                const body = text;
                const type = kind;

                if (value?.metadata.kind === 'chat') {
                  if (!body.trim()) {
                    setErrorMessage('Enter a message before saving.');
                    return;
                  }
                } else if (!name.trim() && !body.trim()) {
                  setErrorMessage('Enter a title or content before saving.');
                  return;
                }

                void execute(async () => {
                  if (value) {
                    if (value.metadata.kind === 'chat') {
                      await vault.appendChat(value, body);
                      clear();
                      onStatus?.('Encrypted message added to chat.');
                    } else {
                      await vault.replace(value, name, body);
                      clear();
                      onStatus?.('Saved new encrypted revision.');
                    }
                  } else {
                    await vault.capture(type, name, body);
                    clear();
                    onStatus?.(
                      type === 'secret'
                        ? 'Encrypted secret saved locally.'
                        : type === 'chat'
                          ? 'Encrypted chat saved locally.'
                          : 'Encrypted note saved locally.',
                    );
                  }
                }, true);
              }}
            >
              {!selected ? (
                <UiSelect
                  label="Kind"
                  value={kind}
                  disabled={busy}
                  options={[
                    { value: 'note', label: 'Note' },
                    { value: 'chat', label: 'Chat' },
                    { value: 'secret', label: 'Secret' },
                  ]}
                  onChange={event => {
                    const value = event.target.value;
                    if (value === 'note' || value === 'chat' || value === 'secret') {
                      setKind(value);
                      if (errorMessage) setErrorMessage('');
                    }
                  }}
                />
              ) : null}

              <UiTextInput
                label="Title"
                value={title}
                maxLength={256}
                helperText={
                  !selected && kind === 'secret'
                    ? 'Secret titles appear as "Protected secret" in the record list until you confirm reveal.'
                    : undefined
                }
                disabled={busy || isChat || isDocument || policyLockedForEdit}
                onChange={event => {
                  setTitle(event.target.value);
                  if (errorMessage) setErrorMessage('');
                }}
              />

              {isDocument && selected ? (
                <div className="vl-vault-doc-meta">
                  <dl className="vl-vault-doc-meta__list">
                    <div className="vl-vault-doc-meta__row">
                      <dt>File type</dt>
                      <dd>{selected.payload.mime ?? 'application/octet-stream'}</dd>
                    </div>
                    <div className="vl-vault-doc-meta__row">
                      <dt>Stored</dt>
                      <dd>{new Date(selected.payload.capturedAt).toLocaleString()}</dd>
                    </div>
                    {selected.payload.hash ? (
                      <div className="vl-vault-doc-meta__row">
                        <dt>Integrity (SHA-256)</dt>
                        <dd className="vl-tabular">
                          {selected.payload.hash.slice(0, 12)}…
                        </dd>
                      </div>
                    ) : null}
                  </dl>
                  {!isPreviewableMime(selected.payload.mime) ? (
                    <p className="vl-vault-governance-desc">
                      Encrypted binary file stored locally. Inline preview is available for
                      UTF-8 text files up to 64 KiB.
                    </p>
                  ) : null}
                </div>
              ) : null}

              {isChat && selected ? (
                <>
                  <pre className="vl-vault-chat-transcript">
                    {selected.payload.fields.text}
                  </pre>
                  <div className="vl-vault-actions-row">
                    <UiButton
                      variant="outline"
                      icon="cloud"
                      disabled={busy || policyLockedForEdit}
                      onClick={() => {
                        const value = selected;
                        void execute(async () => {
                          await vault.deferCloudReview(value, []);
                          clear();
                          onStatus?.('Encrypted review reminder saved locally.');
                        });
                      }}
                    >
                      Store encrypted public-review reminder
                    </UiButton>
                    <UiButton
                      variant="outline"
                      icon="info"
                      disabled={busy}
                      onClick={() => {
                        setOld('');
                        setNext('');
                        void execute(async () => {
                          const ticket = generation.current;
                          const intent = await vault.loadCloudReview(
                            selected.metadata.id,
                            selected.metadata.revision,
                          );
                          if (current(ticket)) {
                            setPreview(
                              intent
                                ? 'Encrypted review intent saved. No outbound request exists.'
                                : 'No review intent.',
                            );
                          }
                        });
                      }}
                    >
                      Inspect encrypted review reminder
                    </UiButton>
                  </div>
                </>
              ) : null}

              {!isDocument ? (
                <UiTextarea
                  id={contentId}
                  label={isChat ? 'New message' : 'Content'}
                  value={text}
                  helperText={
                    isSecret
                      ? 'Stored encrypted on this device; never sent to AI models or cloud sync.'
                      : undefined
                  }
                  maxLength={
                    isChat || (!selected && kind === 'chat') ? 32768 : 131072
                  }
                  disabled={busy || policyLockedForEdit}
                  onChange={event => {
                    setText(event.target.value);
                    if (errorMessage) setErrorMessage('');
                  }}
                />
              ) : null}

              {policyLockedForEdit && selected ? (
                <p className="vl-vault-governance-desc">
                  {selected.metadata.policy.sync !== 'NEVER'
                    ? 'Editing is locked because this revision is staged for encrypted sync.'
                    : 'Editing is locked while encrypted backup is permitted for this revision. Revoke encrypted backup below to edit.'}
                </p>
              ) : null}

              <div className="vl-vault-actions-row">
                {!isDocument ? (
                  <UiButton
                    type="submit"
                    variant="primary"
                    busy={busy}
                    disabled={
                      busy ||
                      policyLockedForEdit ||
                      (Boolean(selected) &&
                        !['note', 'chat', 'secret'].includes(selected!.metadata.kind))
                    }
                  >
                    {selected ? 'Save revision' : 'Save encrypted record'}
                  </UiButton>
                ) : null}

                {selected && onAskLocalAI ? (
                  <UiButton
                    type="button"
                    variant="secondary"
                    icon="shield"
                    disabled={busy}
                    onClick={() => {
                      onAskLocalAI({
                        id: selected.metadata.id,
                        title: selected.payload.title || 'Untitled',
                        kind: selected.metadata.kind,
                        text: selected.payload.fields.text ?? '',
                      });
                    }}
                  >
                    Ask Local AI
                  </UiButton>
                ) : null}

                {selected && selected.metadata.kind !== 'secret' && onAskCloudAI ? (
                  <UiButton
                    type="button"
                    variant="outline"
                    icon="cloud"
                    disabled={busy}
                    onClick={() => {
                      onAskCloudAI({
                        id: selected.metadata.id,
                        title: selected.payload.title || 'Untitled',
                        kind: selected.metadata.kind,
                        text: selected.payload.fields.text ?? '',
                      });
                    }}
                  >
                    Ask Cloud AI (sanitize first)
                  </UiButton>
                ) : null}

                {attachmentIds.map(id => (
                  <UiButton
                    key={id}
                    variant="outline"
                    icon="eye"
                    disabled={busy}
                    onClick={() => {
                      setErrorMessage('');
                      clearTransientSensitive();
                      setPendingAction({
                        kind: 'preview-attachment',
                        recordId: selected!.metadata.id,
                        attachmentId: id,
                      });
                    }}
                  >
                    Preview text attachment
                  </UiButton>
                ))}
              </div>
            </form>

            {preview ? (
              <div className="vl-vault-preview-card">
                <div className="vl-vault-preview-card__header">
                  <span className="vl-vault-preview-card__label">
                    Decrypted session preview
                  </span>
                  <UiButton
                    variant="ghost"
                    icon="eye-off"
                    disabled={busy}
                    onClick={() => setPreview('')}
                  >
                    Hide preview
                  </UiButton>
                </div>
                <pre className="vl-vault-preview-pre">{preview}</pre>
              </div>
            ) : null}
          </div>

          {selected ? (
            <section
              className="vl-card vl-vault-governance-card"
              aria-label="Protected record governance"
            >
              <div className="vl-vault-pane-header">
                <h3 className="vl-heading-card">Governance and storage actions</h3>
                <span className="vl-text-meta">
                  Revision {selected.metadata.revision}
                </span>
              </div>
              <div className="vl-vault-policy-pills">
                <UiStatusPill
                  tone={selected.metadata.policy.egress === 'NEVER' ? 'neutral' : 'vault'}
                  icon="shield"
                  label={
                    selected.metadata.policy.egress === 'NEVER'
                      ? 'Backup: Off'
                      : 'Backup: Permitted'
                  }
                />
                {selected.metadata.kind !== 'secret' ? (
                  <UiStatusPill
                    tone={selected.metadata.policy.sync === 'NEVER' ? 'neutral' : 'cloud'}
                    icon="cloud"
                    label={
                      selected.metadata.policy.sync === 'NEVER'
                        ? 'Sync: Off'
                        : 'Sync: Staged'
                    }
                  />
                ) : null}
              </div>
              <p className="vl-vault-governance-desc">
                Permissions apply strictly to the exact revision shown above. Vault secrets
                never leave encrypted protection or enter AI inference.
              </p>

              <div className="vl-vault-actions-row">
                {selected.metadata.policy.sync === 'NEVER' ? (
                  <UiButton
                    variant="outline"
                    icon="shield"
                    disabled={busy}
                    onClick={() => {
                      const enabled = selected.metadata.policy.egress === 'NEVER';
                      setErrorMessage('');
                      clearTransientSensitive();
                      setPendingAction({
                        kind: 'backup-permission',
                        id: selected.metadata.id,
                        revision: selected.metadata.revision,
                        enabled,
                        isSecret: selected.metadata.kind === 'secret',
                      });
                    }}
                  >
                    {selected.metadata.policy.egress === 'NEVER'
                      ? 'Permit encrypted backup'
                      : 'Revoke encrypted backup'}
                  </UiButton>
                ) : null}

                {['note', 'chat'].includes(selected.metadata.kind) ? (
                  <UiButton
                    variant="outline"
                    icon="cloud"
                    disabled={busy || !canStageSync}
                    onClick={() => {
                      setErrorMessage('');
                      clearTransientSensitive();
                      setPendingAction({
                        kind: 'stage-sync',
                        id: selected.metadata.id,
                        revision: selected.metadata.revision,
                      });
                    }}
                  >
                    Stage encrypted sync
                  </UiButton>
                ) : null}

                {selected.metadata.kind !== 'secret' ? (
                  <UiButton
                    variant="outline"
                    icon="unlock"
                    disabled={busy || !canMoveToNormal}
                    onClick={() => {
                      setErrorMessage('');
                      clearTransientSensitive();
                      setPendingAction({
                        kind: 'move-normal',
                        id: selected.metadata.id,
                        revision: selected.metadata.revision,
                      });
                    }}
                  >
                    Move to Normal storage
                  </UiButton>
                ) : null}
              </div>

              {selected.metadata.lineage.length > 0 ? (
                <p className="vl-vault-governance-desc">
                  Derived records with provenance lineage remain confined to the Vault and
                  cannot move back to Normal storage or stage independent sync.
                </p>
              ) : null}

              <div className="vl-vault-danger-zone">
                <span className="vl-vault-governance-desc">
                  Permanently removes this record and its local Vault history.
                </span>
                <UiButton
                  variant="destructive"
                  destructiveTone="subtle"
                  icon="trash"
                  disabled={busy}
                  onClick={() => {
                    setErrorMessage('');
                    clearTransientSensitive();
                    setPendingAction({
                      kind: 'delete-record',
                      id: selected.metadata.id,
                      revision: selected.metadata.revision,
                    });
                  }}
                >
                  Delete protected record
                </UiButton>
              </div>
            </section>
          ) : null}

          <section
            className="vl-card vl-vault-password-card"
            aria-label="Vault passphrase rotation"
          >
            <button
              type="button"
              className="vl-vault-collapse-btn"
              aria-expanded={passwordOpen}
              aria-controls={passwordOpen ? passwordSectionId : undefined}
              disabled={busy}
              onClick={() => {
                setErrorMessage('');
                clearTransientSensitive();
                setPasswordOpen(prev => !prev);
              }}
            >
              <span className="vl-vault-collapse-btn__title">
                <UiIcon name="lock" size={18} />
                <span>Change password</span>
              </span>
              <UiIcon
                name="chevron"
                direction={passwordOpen ? 'up' : 'down'}
                size={18}
              />
            </button>

            {passwordOpen ? (
              <form
                id={passwordSectionId}
                className="vl-vault-password-body"
                onSubmit={event => {
                  event.preventDefault();
                  const old = oldPassword;
                  const next = nextPassword;
                  clearTransientSensitive();
                  if (!old || !next) {
                    setErrorMessage('Enter both your current and new Vault passphrases.');
                    return;
                  }
                  if (utf8ByteLength(next) > 1024) {
                    setErrorMessage('New passphrase must be 1024 bytes or fewer.');
                    return;
                  }
                  void execute(async () => {
                    try {
                      await vault.changePassword(old, next);
                      onPasswordOutcome?.('success');
                    } catch (err) {
                      onPasswordOutcome?.('error');
                      throw err;
                    }
                  });
                }}
              >
                <UiPasswordInput
                  label="Current password"
                  required
                  autoComplete="current-password"
                  value={oldPassword}
                  disabled={busy}
                  onChange={event => {
                    setOld(event.target.value);
                    if (errorMessage) setErrorMessage('');
                  }}
                />
                <UiPasswordInput
                  label="New password"
                  required
                  autoComplete="new-password"
                  value={nextPassword}
                  disabled={busy}
                  onChange={event => {
                    setNext(event.target.value);
                    if (errorMessage) setErrorMessage('');
                  }}
                />
                {nextPasswordStrength ? (
                  <div className="vl-vault-strength" aria-live="polite">
                    <div className="vl-vault-strength__row">
                      <span className="vl-vault-strength__label">
                        New passphrase strength:{' '}
                        <strong>{nextPasswordStrength.label}</strong>
                      </span>
                    </div>
                    <div className="vl-vault-strength__bar" aria-hidden="true">
                      <span
                        className={`vl-vault-strength__fill vl-vault-strength__fill--${nextPasswordStrength.level}`}
                      />
                    </div>
                    <span className="vl-vault-strength__hint">
                      {nextPasswordStrength.hint}
                    </span>
                  </div>
                ) : null}
                <div className="vl-vault-actions-row">
                  <UiButton
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setErrorMessage('');
                      clearTransientSensitive();
                      setPasswordOpen(false);
                    }}
                  >
                    Cancel password change
                  </UiButton>
                  <UiButton
                    type="submit"
                    variant="outline"
                    icon="lock"
                    busy={busy}
                    disabled={busy}
                  >
                    Change and lock
                  </UiButton>
                </div>
              </form>
            ) : null}
          </section>
        </div>
      </div>

      <UiDialog
        open={pendingAction?.kind === 'reveal-secret'}
        onClose={closePendingDialog}
        title="Reveal protected secret"
        description="Confirm before decrypting and displaying this secret in the current tab."
        closeDisabled={busy}
        footer={
          <>
            <UiButton variant="outline" disabled={busy} onClick={closePendingDialog}>
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="eye"
              busy={busy}
              onClick={() => {
                if (pendingAction?.kind !== 'reveal-secret') return;
                revealItem(pendingAction.item, true);
              }}
            >
              Reveal secret
            </UiButton>
          </>
        }
      >
        <p>
          Revealing a Vault secret decrypts its plaintext on screen until you select
          another record, clear the editor, or lock the Vault. Browser extensions or
          screen sharing in this tab could observe visible content.
        </p>
      </UiDialog>

      <UiDialog
        open={pendingAction?.kind === 'preview-attachment'}
        onClose={closePendingDialog}
        title="Preview encrypted attachment"
        description="Confirm before decrypting this text attachment into session memory."
        closeDisabled={busy}
        footer={
          <>
            <UiButton variant="outline" disabled={busy} onClick={closePendingDialog}>
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="eye"
              busy={busy}
              onClick={() => {
                if (pendingAction?.kind !== 'preview-attachment') return;
                const { recordId, attachmentId } = pendingAction;
                setPendingAction(null);
                void execute(async () => {
                  const ticket = generation.current;
                  const result = await vault.previewAttachment(recordId, attachmentId, true);
                  if (current(ticket)) setPreview(result);
                });
              }}
            >
              Reveal attachment preview
            </UiButton>
          </>
        }
      >
        <p>
          Decrypting this encrypted attachment renders up to 64 KiB of UTF-8 text in a
          dismissible session preview card. Hide the preview or lock the Vault when finished.
        </p>
      </UiDialog>

      <UiDialog
        open={pendingAction?.kind === 'backup-permission'}
        onClose={closePendingDialog}
        title={
          pendingAction?.kind === 'backup-permission' && pendingAction.enabled
            ? 'Permit encrypted backup'
            : 'Revoke encrypted backup'
        }
        description="Update portable encrypted archive eligibility for this exact revision."
        closeDisabled={busy}
        footer={
          <>
            <UiButton variant="outline" disabled={busy} onClick={closePendingDialog}>
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="shield"
              busy={busy}
              onClick={() => {
                if (pendingAction?.kind !== 'backup-permission') return;
                const { id, revision, enabled } = pendingAction;
                setPendingAction(null);
                void execute(async () => {
                  await vault.setBackupPermission(id, revision, enabled, true);
                  clear();
                  onStatus?.(
                    enabled
                      ? 'Encrypted backup permission enabled for this revision.'
                      : 'Encrypted backup permission revoked.',
                  );
                }, true);
              }}
            >
              Confirm backup permission
            </UiButton>
          </>
        }
      >
        <p>
          {pendingAction?.kind === 'backup-permission' && pendingAction.enabled
            ? pendingAction.isSecret
              ? 'Permit this exact secret revision in a separately approved encrypted .vlbak archive? You must still explicitly opt in secrets at backup creation time.'
              : 'Permit this exact Vault revision to be included in an authenticated encrypted .vlbak archive?'
            : 'Revoke future encrypted backup permission for this Vault record? Existing .vlbak files are not modified.'}
        </p>
      </UiDialog>

      <UiDialog
        open={pendingAction?.kind === 'stage-sync'}
        onClose={closePendingDialog}
        title="Stage encrypted Vault sync"
        description="Approve this exact revision for ciphertext-only Vault sync."
        closeDisabled={busy}
        footer={
          <>
            <UiButton variant="outline" disabled={busy} onClick={closePendingDialog}>
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="cloud"
              busy={busy}
              onClick={() => {
                if (pendingAction?.kind !== 'stage-sync') return;
                const { id, revision } = pendingAction;
                setPendingAction(null);
                void execute(async () => {
                  await onSync(id, revision);
                  clear();
                  onStatus?.('Revision staged for encrypted sync.');
                }, true);
              }}
            >
              Confirm sync staging
            </UiButton>
          </>
        }
      >
        <p>
          Staging creates an encrypted outbox operation bound to your independent Vault sync
          key. Secrets and local file attachments are never uploaded, and network dispatch
          still requires explicit queue review.
        </p>
      </UiDialog>

      <UiDialog
        open={pendingAction?.kind === 'move-normal'}
        onClose={closePendingDialog}
        title="Move to Normal storage"
        description="Confirm moving this protected record into unencrypted local Normal storage."
        closeDisabled={busy}
        footer={
          <>
            <UiButton variant="outline" disabled={busy} onClick={closePendingDialog}>
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="unlock"
              busy={busy}
              onClick={() => {
                if (pendingAction?.kind !== 'move-normal') return;
                const { id, revision } = pendingAction;
                clear();
                void execute(() => onReverse(id, revision), true);
              }}
            >
              Confirm move to Normal
            </UiButton>
          </>
        }
      >
        <p>
          Moving to Normal storage stores this record unencrypted on this device so local
          search and local tools can access it. Cloud egress and encrypted sync reset to off,
          and background Vault envelope cleanup may remain pending.
        </p>
      </UiDialog>

      <UiDialog
        open={pendingAction?.kind === 'delete-record'}
        onClose={closePendingDialog}
        title="Delete protected record"
        description="This action permanently deletes local Vault data."
        closeDisabled={busy}
        footer={
          <>
            <UiButton variant="outline" disabled={busy} onClick={closePendingDialog}>
              Cancel
            </UiButton>
            <UiButton
              variant="destructive"
              destructiveTone="solid"
              icon="trash"
              busy={busy}
              onClick={() => {
                if (pendingAction?.kind !== 'delete-record') return;
                const { id, revision } = pendingAction;
                clear();
                void execute(async () => {
                  await vault.remove(id, revision, true);
                  onStatus?.('Protected record deleted from this device.');
                }, true);
              }}
            >
              Confirm delete
            </UiButton>
          </>
        }
      >
        <p>
          Permanently delete this protected Vault record? Its local history is permanently
          deleted from this device, while existing <code>.vlbak</code> backups retain their
          prior contents and are unaffected.
        </p>
      </UiDialog>
    </div>
  );
}
