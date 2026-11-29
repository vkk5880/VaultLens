import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { VaultRecord } from '../core/crypto/vault-repository';
import type { VaultWorkspace } from '../core/knowledge/vault-workspace';
import { UiButton, UiIcon } from './UiButton';
import type { UiIconName } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiPasswordInput, UiSelect, UiTextarea, UiTextInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './vault.css';

type VaultListItem = Awaited<ReturnType<VaultWorkspace['list']>>[number];

export interface VaultRecordsProps {
  vault: VaultWorkspace;
  moveEnabled: boolean;
  onReverse: (id: string, rev: number) => Promise<void>;
  onResume: () => Promise<void>;
  syncEnabled: boolean;
  onSync: (id: string, rev: number) => Promise<void>;
}

const NOOP_SUBSCRIBE = () => () => {};

const KIND_ICONS: Record<string, UiIconName> = {
  note: 'note',
  chat: 'chat',
  secret: 'lock',
  document: 'document',
};

function iconForKind(kind: string): UiIconName {
  return KIND_ICONS[kind] ?? 'note';
}

export function VaultRecords({
  vault,
  moveEnabled,
  onReverse,
  onResume,
  syncEnabled,
  onSync,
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
  const [preview, setPreview] = useState('');
  const [pendingSecret, setPendingSecret] = useState<VaultListItem | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  const contentId = useId();
  const generation = useRef(0);
  const active = useRef(false);

  const current = useCallback(
    (ticket: number) => {
      const snap = vault.snapshot();
      return active.current && generation.current === ticket && snap.unlocked && !snap.pending;
    },
    [vault],
  );

  const clear = useCallback(() => {
    setSelected(null);
    setTitle('');
    setText('');
    setOld('');
    setNext('');
    setPreview('');
    setPendingSecret(null);
  }, []);

  useEffect(() => {
    if (!view.unlocked || view.pending) {
      generation.current++;
      setItems([]);
      clear();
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
      .catch(() => {
        if (current(ticket)) setError(true);
      });
    return () => {
      active.current = false;
      generation.current++;
    };
  }, [vault, view.unlocked, view.pending, clear, current]);

  const execute = async (work: () => Promise<void>, refresh = false) => {
    const ticket = ++generation.current;
    setBusy(true);
    setError(false);
    try {
      await work();
      if (refresh && current(ticket)) {
        const rows = await vault.list();
        if (current(ticket)) setItems(rows);
      }
    } catch {
      if (current(ticket)) setError(true);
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
    if (item.kind === 'secret') {
      setPendingSecret(item);
      return;
    }
    revealItem(item, false);
  };

  if (!view.unlocked || view.pending) {
    return null;
  }

  const attachmentIds =
    selected?.metadata.kind === 'document' &&
    selected.payload.mime?.startsWith('text/') &&
    Array.isArray(selected.payload.fields.attachmentIds)
      ? selected.payload.fields.attachmentIds.filter(
          (id): id is string => typeof id === 'string',
        )
      : [];

  return (
    <div className="vl-vault-workspace">
      <UiBanner
        tone="vault"
        icon="shield"
        message="Vault records stay encrypted at rest on this device. Browser extensions or compromised application code can access unlocked content, and memory clearing is best effort."
      />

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
              onClick={clear}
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
                  if (file) {
                    void execute(async () => {
                      await vault.captureDocument(file);
                    }, true);
                  }
                }}
              />
            </label>

            <UiButton
              variant="outline"
              icon="refresh"
              block
              disabled={busy || !moveEnabled}
              onClick={() => void execute(onResume, true)}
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
                <UiStatusPill
                  tone="vault"
                  icon={iconForKind(selected.metadata.kind)}
                  label={selected.metadata.kind}
                />
              ) : null}
            </div>

            <form
              className="vl-vault-form"
              onSubmit={event => {
                event.preventDefault();
                const value = selected;
                const name = title;
                const body = text;
                const type = kind;
                clear();
                void execute(async () => {
                  if (value) {
                    if (value.metadata.kind === 'chat') {
                      await vault.appendChat(value, body);
                    } else {
                      await vault.replace(value, name, body);
                    }
                  } else {
                    await vault.capture(type, name, body);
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
                    }
                  }}
                />
              ) : null}

              <UiTextInput
                label="Title"
                value={title}
                maxLength={256}
                disabled={
                  busy ||
                  selected?.metadata.kind === 'chat' ||
                  selected?.metadata.kind === 'document'
                }
                onChange={event => setTitle(event.target.value)}
              />

              {selected?.metadata.kind === 'chat' ? (
                <>
                  <pre className="vl-vault-chat-transcript">
                    {selected.payload.fields.text}
                  </pre>
                  <div className="vl-vault-actions-row">
                    <UiButton
                      variant="outline"
                      icon="cloud"
                      disabled={busy}
                      onClick={() => {
                        const value = selected;
                        clear();
                        void execute(async () => {
                          await vault.deferCloudReview(value, []);
                        });
                      }}
                    >
                      Store encrypted public-review reminder
                    </UiButton>
                    <UiButton
                      variant="outline"
                      icon="info"
                      disabled={busy}
                      onClick={() =>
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
                        })
                      }
                    >
                      Inspect encrypted review reminder
                    </UiButton>
                  </div>
                </>
              ) : null}

              <UiTextarea
                id={contentId}
                label={selected?.metadata.kind === 'chat' ? 'New message' : 'Content'}
                value={text}
                maxLength={
                  selected?.metadata.kind === 'chat' || (!selected && kind === 'chat')
                    ? 32768
                    : 131072
                }
                disabled={busy || selected?.metadata.kind === 'document'}
                onChange={event => setText(event.target.value)}
              />

              <div className="vl-vault-actions-row">
                <UiButton
                  type="submit"
                  variant="primary"
                  busy={busy}
                  disabled={
                    busy ||
                    (Boolean(selected) &&
                      !['note', 'chat', 'secret'].includes(selected!.metadata.kind))
                  }
                >
                  {selected ? 'Save revision' : 'Save encrypted record'}
                </UiButton>
              </div>

              {attachmentIds.map(id => (
                <UiButton
                  key={id}
                  variant="outline"
                  icon="eye"
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm('Reveal the encrypted attachment in this tab?')) {
                      return;
                    }
                    const recordId = selected!.metadata.id;
                    void execute(async () => {
                      const ticket = generation.current;
                      const result = await vault.previewAttachment(recordId, id, true);
                      if (current(ticket)) setPreview(result);
                    });
                  }}
                >
                  Preview text attachment
                </UiButton>
              ))}

              {preview ? <pre className="vl-vault-preview-pre">{preview}</pre> : null}

              {selected ? (
                <div className="vl-vault-actions-row">
                  {['note', 'chat'].includes(selected.metadata.kind) ? (
                    <UiButton
                      variant="outline"
                      icon="cloud"
                      disabled={busy || !syncEnabled}
                      onClick={() => {
                        if (
                          !window.confirm(
                            'Approve this exact revision for encrypted Vault sync? No secret or attachment is uploaded.',
                          )
                        ) {
                          return;
                        }
                        const { id, revision } = selected.metadata;
                        clear();
                        void execute(() => onSync(id, revision));
                      }}
                    >
                      Stage encrypted sync
                    </UiButton>
                  ) : null}

                  {selected.metadata.policy.sync === 'NEVER' ? (
                    <UiButton
                      variant="outline"
                      icon="shield"
                      disabled={busy}
                      onClick={() => {
                        const enabled = selected.metadata.policy.egress === 'NEVER';
                        if (
                          !window.confirm(
                            enabled
                              ? selected.metadata.kind === 'secret'
                                ? 'Permit this exact secret revision in a separately approved encrypted backup?'
                                : 'Permit this exact revision in an encrypted backup?'
                              : 'Revoke future encrypted backup permission?',
                          )
                        ) {
                          return;
                        }
                        const { id, revision } = selected.metadata;
                        clear();
                        void execute(async () => {
                          await vault.setBackupPermission(id, revision, enabled, true);
                        });
                      }}
                    >
                      {selected.metadata.policy.egress === 'NEVER'
                        ? 'Permit encrypted backup'
                        : 'Revoke encrypted backup'}
                    </UiButton>
                  ) : null}

                  {selected.metadata.kind !== 'secret' ? (
                    <UiButton
                      variant="outline"
                      icon="unlock"
                      disabled={busy || !moveEnabled}
                      onClick={() => {
                        if (
                          !window.confirm(
                            'Move to unencrypted local storage? Cloud and sync stay off.',
                          )
                        ) {
                          return;
                        }
                        const { id, revision } = selected.metadata;
                        clear();
                        void execute(() => onReverse(id, revision), true);
                      }}
                    >
                      Move to Normal storage
                    </UiButton>
                  ) : null}

                  <UiButton
                    variant="destructive"
                    destructiveTone="subtle"
                    icon="trash"
                    disabled={busy}
                    onClick={() => {
                      if (
                        !window.confirm(
                          'Permanently delete this local Vault record and its local history? Existing backups are unaffected.',
                        )
                      ) {
                        return;
                      }
                      const { id, revision } = selected.metadata;
                      clear();
                      void execute(() => vault.remove(id, revision, true), true);
                    }}
                  >
                    Delete protected record
                  </UiButton>
                </div>
              ) : null}
            </form>
          </div>

          <form
            className="vl-card vl-vault-card"
            onSubmit={event => {
              event.preventDefault();
              const old = oldPassword;
              const next = nextPassword;
              clear();
              void execute(() => vault.changePassword(old, next));
            }}
          >
            <h3 className="vl-heading-card">Change password</h3>
            <UiPasswordInput
              label="Current password"
              required
              autoComplete="current-password"
              value={oldPassword}
              disabled={busy}
              onChange={event => setOld(event.target.value)}
            />
            <UiPasswordInput
              label="New password"
              required
              autoComplete="new-password"
              value={nextPassword}
              disabled={busy}
              onChange={event => setNext(event.target.value)}
            />
            <div className="vl-vault-actions-row">
              <UiButton type="submit" variant="outline" icon="lock" disabled={busy}>
                Change and lock
              </UiButton>
            </div>
          </form>
        </div>
      </div>

      <UiDialog
        open={pendingSecret !== null}
        onClose={() => {
          if (!busy) setPendingSecret(null);
        }}
        title="Reveal protected secret"
        description="Confirm before decrypting and displaying this secret in the current tab."
        closeDisabled={busy}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={busy}
              onClick={() => setPendingSecret(null)}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="eye"
              busy={busy}
              onClick={() => {
                if (!pendingSecret) return;
                const target = pendingSecret;
                revealItem(target, true);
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

      {error ? (
        <UiBanner
          tone="danger"
          message="Protected operation could not be completed. Unlock again if the session changed."
        />
      ) : null}
    </div>
  );
}
