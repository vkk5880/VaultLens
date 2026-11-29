import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { NormalRecord } from '../core/storage/schema';
import type {
  ConflictChoice,
  ConflictPreview,
  ReviewConflict,
} from '../core/sync/conflict-review';
import { SyncAccount } from './SyncAccount';
import { SyncConflictReview } from './SyncConflictReview';
import { SyncSettings } from './SyncSettings';
import { UiButton } from './UiButton';
import { UiPasswordInput, UiSelect, UiTextarea, UiTextInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import type { UiStatusTone } from './UiStatus';
import './sync.css';

type Queue = Awaited<ReturnType<LocalWorkspace['syncQueue']>>;
type QueueRow = Queue[number];

export interface WorkspaceSyncProps {
  workspace: LocalWorkspace;
  selected: NormalRecord | null;
  lockEpoch?: number | undefined;
  onChanged?: (() => Promise<void>) | undefined;
}

function stateTone(state: QueueRow['state']): UiStatusTone {
  switch (state) {
    case 'conflict':
      return 'danger';
    case 'uncertain':
    case 'quarantined':
      return 'warning';
    case 'confirmed':
    case 'resolved':
      return 'privacy';
    case 'pending':
    default:
      return 'cloud';
  }
}

function QueueItemCard({
  row,
  busy,
  tierEnabled,
  onReviewConflict,
  onDispatch,
}: {
  row: QueueRow;
  busy: boolean;
  tierEnabled: boolean;
  onReviewConflict: (id: string, secret: string) => void;
  onDispatch: (row: QueueRow, secret: string) => void;
}) {
  const [secret, setSecret] = useState('');
  const pendingExhausted = row.state === 'pending' && row.attempts >= 5;

  return (
    <li className="vl-sync-queue-card">
      <div className="vl-sync-queue-card__meta">
        <span>
          {row.tier} revision <span className="vl-tabular">{row.revision}</span>
        </span>
        <UiStatusPill label={row.state} tone={stateTone(row.state)} />
        <span className="vl-text-meta vl-tabular">Attempts: {row.attempts}</span>
        {row.needsReview && (row.state === 'pending' || row.state === 'uncertain') ? (
          <UiStatusPill label="fresh review required" tone="warning" />
        ) : null}
      </div>

      {row.state === 'conflict' ? (
        <form
          className="vl-sync-form"
          onSubmit={event => {
            event.preventDefault();
            const submitted = secret;
            setSecret('');
            onReviewConflict(row.id, submitted);
          }}
        >
          {row.tier === 'NORMAL' ? (
            <UiPasswordInput
              label="Normal recovery secret"
              name="secret"
              autoComplete="off"
              required
              disabled={busy}
              value={secret}
              onChange={event => setSecret(event.currentTarget.value)}
            />
          ) : (
            <p className="vl-sync-card__lead">Unlock Vault to review the conflict.</p>
          )}
          <div className="vl-sync-card__actions">
            <UiButton
              type="submit"
              variant="secondary"
              disabled={busy || !tierEnabled}
            >
              Review encrypted conflict
            </UiButton>
          </div>
        </form>
      ) : null}

      {row.state === 'pending' || row.state === 'uncertain' ? (
        <form
          className="vl-sync-form"
          onSubmit={event => {
            event.preventDefault();
            const submitted = secret;
            setSecret('');
            onDispatch(row, submitted);
          }}
        >
          {row.state === 'uncertain' ? (
            <p className="vl-sync-card__lead">
              Receipt status is uncertain. Checking the server receipt never authorizes
              automatic replay.
            </p>
          ) : pendingExhausted ? (
            <p className="vl-sync-card__lead">
              Retry limit reached (5 attempts). Automatic dispatch is disabled.
            </p>
          ) : null}
          {row.tier === 'NORMAL' ? (
            <UiPasswordInput
              label="Normal recovery secret"
              name="secret"
              autoComplete="off"
              required
              disabled={busy || !tierEnabled}
              value={secret}
              onChange={event => setSecret(event.currentTarget.value)}
            />
          ) : (
            <p className="vl-sync-card__lead">
              Unlock Vault before reviewing this operation.
            </p>
          )}
          <div className="vl-sync-card__actions">
            <UiButton
              type="submit"
              variant="secondary"
              disabled={busy || !tierEnabled || pendingExhausted}
            >
              {row.state === 'uncertain'
                ? 'Check receipt'
                : 'Review and send encrypted revision'}
            </UiButton>
          </div>
        </form>
      ) : null}
    </li>
  );
}

export function WorkspaceSync({ workspace, selected, lockEpoch, onChanged }: WorkspaceSyncProps) {
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<
    'selected' | 'cancelled' | 'collision' | 'unavailable' | null
  >(null);
  const [status, setStatus] = useState('');
  const [actions, setActions] = useState<
    Awaited<ReturnType<LocalWorkspace['pendingSyncActions']>>
  >([]);
  const [queue, setQueue] = useState<Queue>([]);
  const [retention, setRetention] = useState<{
    secret: string;
    envelope: string;
  } | null>(null);
  const [conflict, setConflict] = useState<ConflictPreview | null>(null);
  const [stageSecret, setStageSecret] = useState('');
  const [cleanupId, setCleanupId] = useState('');
  const [recoveryTier, setRecoveryTier] = useState<'NORMAL' | 'VAULT'>('NORMAL');
  const [recoveryEnvelope, setRecoveryEnvelope] = useState('');
  const [recoveryPassword, setRecoveryPassword] = useState('');

  const conflictChoice = useRef<((value: ConflictChoice | null) => void) | null>(null);
  const retain = useRef<((value: boolean) => void) | null>(null);
  const [, refresh] = useState(0);

  const reviewConflict: ReviewConflict = (preview, signal) =>
    new Promise(resolve => {
      if (signal.aborted) {
        resolve(null);
        return;
      }
      const finish = (value: ConflictChoice | null) => {
        signal.removeEventListener('abort', cancel);
        conflictChoice.current = null;
        setConflict(null);
        resolve(value);
      };
      const cancel = () => finish(null);
      conflictChoice.current = finish;
      signal.addEventListener('abort', cancel, { once: true });
      setConflict(preview);
    });

  function finishRetention(retained: boolean) {
    const resolver = retain.current;
    retain.current = null;
    setRetention(null);
    resolver?.(retained);
  }

  const prevLockEpoch = useRef(lockEpoch);

  useEffect(() => {
    setStageSecret('');
  }, [selected?.metadata.id, selected?.metadata.revision]);

  useEffect(() => {
    if (prevLockEpoch.current !== lockEpoch) {
      prevLockEpoch.current = lockEpoch;
      conflictChoice.current?.(null);
      finishRetention(false);
      setStageSecret('');
      setCleanupId('');
      setRecoveryEnvelope('');
      setRecoveryPassword('');
    }
  }, [lockEpoch]);

  useEffect(() => {
    const unsubscribe = workspace.syncSubscribe(() => {
      if (!workspace.syncSelected) {
        conflictChoice.current?.(null);
        retain.current?.(false);
        retain.current = null;
        setRetention(null);
        setQueue([]);
        setActions([]);
        setStageSecret('');
        setCleanupId('');
        setRecoveryEnvelope('');
        setRecoveryPassword('');
      }
      refresh(n => n + 1);
    });
    return () => {
      unsubscribe();
      conflictChoice.current?.(null);
      retain.current?.(false);
      retain.current = null;
    };
  }, [workspace]);

  const run = async (
    action: () => Promise<void>,
    cancelledMessage = 'Sync operation cancelled. Local records were preserved.',
  ) => {
    setBusy(true);
    setStatus('');
    try {
      await action();
    } catch (err) {
      setStatus(
        err instanceof Error && err.message === 'CANCELLED'
          ? cancelledMessage
          : 'Sync refused or unavailable. Local records were preserved.',
      );
    } finally {
      setBusy(false);
    }
  };

  const tiers = workspace.syncTiers;
  const stageableSelected =
    selected && (selected.metadata.kind === 'note' || selected.metadata.kind === 'chat')
      ? selected
      : null;

  return (
    <div className="vl-sync-stack">
      <SyncAccount
        enabled={workspace.syncEnabled}
        selected={workspace.syncSelected}
        pending={busy}
        outcome={outcome}
        onSelect={() =>
          run(async () => {
            setOutcome(await workspace.connectSync(true));
            setQueue(await workspace.syncQueue());
            setActions(await workspace.pendingSyncActions());
          })
        }
        onDisconnect={() =>
          run(async () => {
            finishRetention(false);
            conflictChoice.current?.(null);
            setStageSecret('');
            setCleanupId('');
            setRecoveryEnvelope('');
            setRecoveryPassword('');
            await workspace.disconnectSync();
            setQueue([]);
            setActions([]);
            setOutcome(null);
          })
        }
      />

      <SyncSettings
        releaseVerified={workspace.syncEnabled && workspace.syncSelected}
        normal={tiers.normal}
        vault={tiers.vault}
        busy={busy}
        onChange={(tier, enabled) =>
          void run(async () => {
            if (
              !window.confirm(
                enabled
                  ? 'Explicitly enable encrypted sync for this tier?'
                  : 'Revoke this tier locally? Remote copies require a separate confirmed action.',
              )
            ) {
              return;
            }
            await workspace.optInSync(tier, enabled, true);
            setQueue(await workspace.syncQueue());
            setActions(await workspace.pendingSyncActions());
          })
        }
      />

      {workspace.syncSelected ? (
        <section aria-label="Sync operations" className="vl-sync-ops">
          {/* Panel 1: Normal Key Setup & Record Staging */}
          <div className="vl-card vl-sync-panel">
            <div className="vl-sync-panel__header">
              <h3 className="vl-heading-card">Normal key setup &amp; record staging</h3>
              <UiButton
                variant="secondary"
                icon="lock"
                disabled={busy || !tiers.normal}
                onClick={() =>
                  void run(async () => {
                    let retained = false;
                    await workspace.setupNormalSync(
                      material =>
                        new Promise<boolean>(resolve => {
                          retain.current = ok => {
                            retained = ok;
                            resolve(ok);
                          };
                          setRetention({
                            secret: material.secret,
                            envelope: JSON.stringify(material.envelope),
                          });
                        }),
                    );
                    setStatus(
                      retained
                        ? 'Recovery material retained and local key initialized.'
                        : 'Recovery key creation cancelled.',
                    );
                  }, 'Recovery key creation cancelled.')
                }
              >
                Create Normal recovery key
              </UiButton>
            </div>

            <UiDialog
              open={retention !== null}
              onClose={() => finishRetention(false)}
              title="Retain recovery material"
              description="Save both values securely and separately from this device. Do not share them or upload them. Losing the recovery material may make remote ciphertext unrecoverable."
              footer={
                <>
                  <UiButton variant="outline" onClick={() => finishRetention(false)}>
                    Cancel key creation
                  </UiButton>
                  <UiButton variant="primary" onClick={() => finishRetention(true)}>
                    I retained both values
                  </UiButton>
                </>
              }
            >
              {retention ? (
                <div className="vl-sync-form">
                  <UiTextarea
                    label="Recovery secret"
                    readOnly
                    value={retention.secret}
                    minRows={2}
                    className="vl-sync-mono-field"
                  />
                  <UiTextarea
                    label="Local wrapped key"
                    readOnly
                    value={retention.envelope}
                    minRows={4}
                    className="vl-sync-mono-field"
                  />
                </div>
              ) : null}
            </UiDialog>

            {stageableSelected ? (
              <form
                className="vl-sync-form"
                onSubmit={event => {
                  event.preventDefault();
                  const secret = stageSecret;
                  setStageSecret('');
                  if (
                    !window.confirm(
                      'Stage this exact revision for encrypted sync? A new account review is required before upload.',
                    )
                  ) {
                    return;
                  }
                  void run(async () => {
                    await workspace.stageNormalSync(
                      stageableSelected.metadata.id,
                      stageableSelected.metadata.revision,
                      secret,
                      true,
                    );
                    await onChanged?.();
                    setStatus(
                      'Encrypted revision staged. Reconnect and opt in before dispatch.',
                    );
                    setQueue(await workspace.syncQueue());
                    setActions(await workspace.pendingSyncActions());
                  });
                }}
              >
                <UiPasswordInput
                  label="Normal recovery secret"
                  name="secret"
                  autoComplete="off"
                  required
                  disabled={busy || !tiers.normal}
                  value={stageSecret}
                  onChange={event => setStageSecret(event.currentTarget.value)}
                />
                <div className="vl-sync-card__actions">
                  <UiButton
                    type="submit"
                    variant="secondary"
                    disabled={busy || !tiers.normal}
                  >
                    Stage selected Normal record
                  </UiButton>
                </div>
              </form>
            ) : (
              <p className="vl-sync-card__lead">
                Select a local Normal chat or note to stage an encrypted revision.
              </p>
            )}
          </div>

          {/* Panel 2: Encrypted Outbox Queue */}
          <div className="vl-card vl-sync-panel">
            <div className="vl-sync-panel__header">
              <h3 className="vl-heading-card">Encrypted outbox queue</h3>
              <UiButton
                variant="outline"
                icon="refresh"
                disabled={busy}
                onClick={() => void run(async () => setQueue(await workspace.syncQueue()))}
              >
                Refresh encrypted queue
              </UiButton>
            </div>

            {conflict ? (
              <SyncConflictReview
                preview={conflict}
                onChoose={choice => conflictChoice.current?.(choice)}
              />
            ) : null}

            {queue.length === 0 ? (
              <p className="vl-sync-card__lead">
                No queued encrypted sync operations in this account scope.
              </p>
            ) : (
              <ul className="vl-sync-queue-list">
                {queue.map(row => (
                  <QueueItemCard
                    key={`${row.id}:${lockEpoch ?? 0}`}
                    row={row}
                    busy={busy}
                    tierEnabled={row.tier === 'NORMAL' ? tiers.normal : tiers.vault}
                    onReviewConflict={(id, secret) => {
                      if (
                        !window.confirm(
                          'Read the current and conflicting encrypted revisions for explicit review?',
                        )
                      ) {
                        return;
                      }
                      void run(async () => {
                        await workspace.resolveSyncConflict(
                          id,
                          secret,
                          reviewConflict,
                          true,
                        );
                        await onChanged?.();
                        setStatus(
                          'Conflict resolution staged. Reconnect and review before dispatch.',
                        );
                        setQueue(await workspace.syncQueue());
                      }, 'Conflict review cancelled. Local records were preserved.');
                    }}
                    onDispatch={(targetRow, secret) => {
                      if (
                        !window.confirm(
                          targetRow.state === 'uncertain'
                            ? 'Check the existing server receipt only? An absent receipt does not authorize replay.'
                            : 'Review the current canonical revision and send this exact encrypted operation?',
                        )
                      ) {
                        return;
                      }
                      void run(async () => {
                        const result = await workspace.dispatchSync(
                          targetRow.id,
                          true,
                          secret,
                        );
                        setStatus(
                          result === 'uncertain'
                            ? 'Delivery remains uncertain. No automatic replay.'
                            : result === 'confirmed'
                              ? 'Encrypted operation confirmed.'
                              : result === 'conflict'
                                ? 'Conflict retained; no local overwrite.'
                                : 'Encrypted operation remains pending.',
                        );
                        setQueue(await workspace.syncQueue());
                        setActions(await workspace.pendingSyncActions());
                      });
                    }}
                  />
                ))}
              </ul>
            )}
          </div>

          {/* Panel 3: Pending Remote Revocation & Cleanup */}
          <div className="vl-card vl-sync-panel">
            <div className="vl-sync-panel__header">
              <h3 className="vl-heading-card">Pending remote revocation &amp; cleanup</h3>
              <UiButton
                variant="outline"
                icon="refresh"
                disabled={busy}
                onClick={() =>
                  void run(async () => setActions(await workspace.pendingSyncActions()))
                }
              >
                Refresh pending remote actions
              </UiButton>
            </div>

            <p className="vl-sync-card__lead">
              Local revocation stays in effect immediately on this device. Previous
              copies outside this service cannot be erased.
            </p>

            {actions.length > 0 ? (
              <ul className="vl-sync-action-list">
                {actions.map(action => (
                  <li key={action.id} className="vl-sync-action-row">
                    <span>
                      {action.tier} —{' '}
                      {action.kind === 'revoke'
                        ? 'Remote revocation pending'
                        : 'Remote cleanup pending'}
                    </span>
                    <UiButton
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          if (
                            !window.confirm(
                              'Apply this separately authorized remote action? Local revocation stays in effect.',
                            )
                          ) {
                            return;
                          }
                          const result = await (action.kind === 'revoke'
                            ? workspace.applyRemoteRevocation(action.id, true)
                            : workspace.cleanupRemote(action.id, true));
                          setStatus(
                            result === 'complete'
                              ? 'Remote action acknowledged.'
                              : 'Remote action remains pending.',
                          );
                          setActions(await workspace.pendingSyncActions());
                        })
                      }
                    >
                      Apply remote action
                    </UiButton>
                  </li>
                ))}
              </ul>
            ) : null}

            <form
              className="vl-sync-form"
              onSubmit={event => {
                event.preventDefault();
                const id = cleanupId;
                setCleanupId('');
                if (
                  !window.confirm(
                    'Authorize remote cleanup for this pending intent? Previous copies outside this service cannot be erased.',
                  )
                ) {
                  return;
                }
                void run(async () => {
                  setStatus(
                    (await workspace.cleanupRemote(id, true)) === 'complete'
                      ? 'Remote deletion acknowledged.'
                      : 'Remote cleanup remains pending.',
                  );
                });
              }}
            >
              <UiTextInput
                label="Remote cleanup intent ID"
                name="cleanup"
                maxLength={256}
                required
                disabled={busy}
                value={cleanupId}
                onChange={event => setCleanupId(event.currentTarget.value)}
              />
              <div className="vl-sync-card__actions">
                <UiButton type="submit" variant="outline" disabled={busy}>
                  Run bounded cleanup
                </UiButton>
              </div>
            </form>
          </div>

          {/* Panel 4: Read-Only Remote Snapshot Recovery */}
          <div className="vl-card vl-sync-panel">
            <h3 className="vl-heading-card">Read-only remote recovery</h3>
            <p className="vl-sync-card__lead">
              Use your local wrapped key and its secret/password. Vault recovery
              requires an unlocked destination Vault. Imported writer keys are never
              installed.
            </p>

            <form
              className="vl-sync-form"
              onSubmit={event => {
                event.preventDefault();
                const tier = recoveryTier;
                const wrapper = recoveryEnvelope;
                const password = recoveryPassword;
                setRecoveryEnvelope('');
                setRecoveryPassword('');
                void run(async () => {
                  if (
                    !window.confirm(
                      'Read and verify the entire bounded remote snapshot? Nothing is uploaded.',
                    )
                  ) {
                    return;
                  }
                  const result = await workspace.recoverRemoteSync(
                    tier,
                    JSON.parse(wrapper),
                    password,
                    null,
                    true,
                    async (records, tombstones, conflicts) =>
                      conflicts === 0 &&
                      window.confirm(
                        'Recover ' +
                          records +
                          ' records and ' +
                          tombstones +
                          ' tombstones locally? Existing records are preserved.',
                      ),
                  );
                  await onChanged?.();
                  setStatus(
                    'Recovered ' +
                      result.count +
                      ' records and ' +
                      result.tombstones +
                      ' deletion markers. Local recovery complete.',
                  );
                });
              }}
            >
              <UiSelect
                label="Tier"
                name="tier"
                value={recoveryTier}
                disabled={busy}
                options={[
                  { value: 'NORMAL', label: 'Normal' },
                  { value: 'VAULT', label: 'Vault' },
                ]}
                onChange={event =>
                  setRecoveryTier(
                    event.currentTarget.value === 'VAULT' ? 'VAULT' : 'NORMAL',
                  )
                }
              />
              <UiTextarea
                label="Local wrapped key"
                name="envelope"
                required
                maxLength={8192}
                disabled={busy}
                value={recoveryEnvelope}
                onChange={event => setRecoveryEnvelope(event.currentTarget.value)}
                className="vl-sync-mono-field"
              />
              <UiPasswordInput
                label="Recovery secret or Vault password"
                name="password"
                autoComplete="off"
                required
                disabled={busy}
                value={recoveryPassword}
                onChange={event => setRecoveryPassword(event.currentTarget.value)}
              />
              <div className="vl-sync-card__actions">
                <UiButton type="submit" variant="secondary" disabled={busy}>
                  Recover complete bounded server snapshot
                </UiButton>
              </div>
            </form>
          </div>
        </section>
      ) : null}

      <div
        role="status"
        aria-live="polite"
        className={
          status
            ? 'vl-sync-status vl-sync-status--info'
            : 'vl-sync-status vl-sync-status--empty'
        }
      >
        {status || null}
      </div>
    </div>
  );
}
