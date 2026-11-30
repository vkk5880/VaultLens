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

interface VaultRecordCandidate {
  readonly id: string;
  readonly revision: number;
  readonly kind: string;
  readonly title: string;
}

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

function describeSyncError(err: unknown, cancelledMessage: string): string {
  if (err instanceof SyntaxError) {
    return 'Invalid wrapped key JSON. Paste the exact local wrapped key JSON saved during setup.';
  }
  const code = err instanceof Error ? err.message : '';
  switch (code) {
    case 'CANCELLED':
      return cancelledMessage;
    case 'ALREADY_CONFIGURED':
      return 'A local Normal recovery key is already configured for this Google account. Use your existing secret to stage and sync records.';
    case 'RECOVERY_REQUIRED':
      return 'This Google account already has a provisioned sync key from another setup. Use Read-only remote recovery below instead of overwriting remote key identity.';
    case 'CLEANUP_PENDING':
      return 'Complete pending remote revocation or cleanup below before re-enabling sync for this tier.';
    case 'CONFLICT':
      return 'Record revision or remote sync state changed concurrently. Refresh the queue or review the latest revision. Local records were preserved.';
    case 'STALE_OPERATION':
      return 'Session state changed before completion. Reconnect and review the latest revision. Local records were preserved.';
    case 'QUOTA':
      return 'Sync size or outbox capacity limit reached. Local records were preserved.';
    case 'ATTESTATION_DENIED':
      return 'App Check attestation could not be verified. Local records were preserved.';
    default:
      return 'Sync refused or unavailable. Verify your recovery secret or Vault unlock state. Local records were preserved.';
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
              automatic replay; if absent on the server, disconnect the account to quarantine it
              before staging a fresh revision.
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

      {row.state === 'quarantined' ? (
        <p className="vl-sync-card__lead">
          Quarantined after disconnecting or session revocation. Re-stage the current record
          revision above if you still want to sync it.
        </p>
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
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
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

  // Sync Now batch secret prompt state
  const [syncNowDialogOpen, setSyncNowDialogOpen] = useState(false);
  const [syncNowSecret, setSyncNowSecret] = useState('');

  // Optional in-place Normal & Vault record staging helpers
  const [localCandidates, setLocalCandidates] = useState<NormalRecord[]>([]);
  const [pickedNormalId, setPickedNormalId] = useState('');
  const [vaultUnlocked, setVaultUnlocked] = useState<boolean | null>(null);
  const [vaultConfigured, setVaultConfigured] = useState(true);
  const [vaultUnlockPassword, setVaultUnlockPassword] = useState('');
  const [vaultCandidates, setVaultCandidates] = useState<VaultRecordCandidate[]>([]);
  const [pickedVaultId, setPickedVaultId] = useState('');

  const conflictChoice = useRef<((value: ConflictChoice | null) => void) | null>(null);
  const retain = useRef<((value: boolean) => void) | null>(null);
  const [, refresh] = useState(0);

  const canListNormal = typeof (workspace as Partial<LocalWorkspace>).list === 'function';
  const canOpenVault =
    typeof (workspace as Partial<LocalWorkspace>).openVault === 'function' &&
    typeof (workspace as Partial<LocalWorkspace>).stageVaultSync === 'function';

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

  function clearTransientSecretsAndState() {
    setStageSecret('');
    setCleanupId('');
    setRecoveryEnvelope('');
    setRecoveryPassword('');
    setSyncNowDialogOpen(false);
    setSyncNowSecret('');
    setVaultUnlockPassword('');
    setVaultCandidates([]);
    setPickedVaultId('');
  }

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
      setVaultUnlocked(false);
      clearTransientSecretsAndState();
    }
  }, [lockEpoch]);

  useEffect(() => {
    let active = true;
    if (workspace.syncSelected && canListNormal) {
      void Promise.all([workspace.syncQueue(), workspace.pendingSyncActions()])
        .then(([nextQueue, nextActions]) => {
          if (active && workspace.syncSelected) {
            setQueue(nextQueue);
            setActions(nextActions);
          }
        })
        .catch(() => {});
    }

    const unsubscribe = workspace.syncSubscribe(() => {
      if (!workspace.syncSelected) {
        conflictChoice.current?.(null);
        retain.current?.(false);
        retain.current = null;
        setRetention(null);
        setQueue([]);
        setActions([]);
        setLocalCandidates([]);
        setPickedNormalId('');
        setVaultUnlocked(null);
        clearTransientSecretsAndState();
      }
      refresh(n => n + 1);
    });
    return () => {
      active = false;
      unsubscribe();
      conflictChoice.current?.(null);
      retain.current?.(false);
      retain.current = null;
    };
  }, [workspace, canListNormal]);

  const run = async (
    action: () => Promise<void>,
    cancelledMessage = 'Sync operation cancelled. Local records were preserved.',
  ) => {
    setBusy(true);
    setStatus('');
    try {
      await action();
    } catch (err) {
      setStatus(describeSyncError(err, cancelledMessage));
    } finally {
      setBusy(false);
    }
  };

  const tiers = workspace.syncTiers;
  const pickedNormalRecord =
    localCandidates.find(item => item.metadata.id === pickedNormalId) ?? null;
  const stageableSelected =
    selected && (selected.metadata.kind === 'note' || selected.metadata.kind === 'chat')
      ? selected
      : pickedNormalRecord;

  const pendingCount = queue.filter(r => r.state === 'pending').length;
  const confirmedCount = queue.filter(r => r.state === 'confirmed').length;
  const conflictCount = queue.filter(r => r.state === 'conflict').length;
  const uncertainCount = queue.filter(r => r.state === 'uncertain').length;

  function eligibleSyncNowItems(rows: Queue): QueueRow[] {
    const now = Date.now();
    return rows.filter(row => {
      const tierActive = row.tier === 'NORMAL' ? tiers.normal : tiers.vault;
      if (!tierActive) return false;
      if (row.state === 'uncertain') return true;
      if (row.state === 'pending') {
        return row.attempts < 5 && now >= row.retryAt;
      }
      return false;
    });
  }

  async function executeSyncNow(normalSecretForBatch: string) {
    const latestQueue = await workspace.syncQueue();
    const latestActions = await workspace.pendingSyncActions();
    setQueue(latestQueue);
    setActions(latestActions);

    const eligible = eligibleSyncNowItems(latestQueue);
    const activeConflicts = latestQueue.filter(
      row =>
        row.state === 'conflict' && (row.tier === 'NORMAL' ? tiers.normal : tiers.vault),
    ).length;

    if (eligible.length === 0) {
      const stamp = new Date().toLocaleTimeString();
      setLastSyncedAt(stamp);
      if (activeConflicts > 0) {
        setStatus(
          `Sync checked (${stamp}): ${activeConflicts} conflict${activeConflicts === 1 ? '' : 's'} require review below before upload.`,
        );
      } else {
        setStatus(
          `Up to date (${stamp}) — no pending encrypted operations for active tiers.`,
        );
      }
      return;
    }

    let confirmed = 0;
    let conflicts = 0;
    let uncertain = 0;
    for (const item of eligible) {
      const outcomeState = await workspace.dispatchSync(
        item.id,
        true,
        item.tier === 'NORMAL' ? normalSecretForBatch : '',
      );
      if (outcomeState === 'confirmed') confirmed++;
      else if (outcomeState === 'conflict') conflicts++;
      else if (outcomeState === 'uncertain') uncertain++;
    }

    const updatedQueue = await workspace.syncQueue();
    const updatedActions = await workspace.pendingSyncActions();
    setQueue(updatedQueue);
    setActions(updatedActions);
    const stamp = new Date().toLocaleTimeString();
    setLastSyncedAt(stamp);

    const parts = [`${confirmed} confirmed`];
    if (conflicts > 0) parts.push(`${conflicts} conflict${conflicts === 1 ? '' : 's'}`);
    if (uncertain > 0) parts.push(`${uncertain} uncertain`);
    setStatus(`Sync complete (${stamp}): ${parts.join(', ')}.`);
  }

  function handleSyncNowClick() {
    void run(async () => {
      const latestQueue = await workspace.syncQueue();
      const latestActions = await workspace.pendingSyncActions();
      setQueue(latestQueue);
      setActions(latestActions);

      const eligible = eligibleSyncNowItems(latestQueue);
      if (eligible.some(item => item.tier === 'NORMAL')) {
        setSyncNowSecret('');
        setSyncNowDialogOpen(true);
        return;
      }
      await executeSyncNow('');
    });
  }

  return (
    <div className="vl-sync-stack">
      <SyncAccount
        enabled={workspace.syncEnabled}
        selected={workspace.syncSelected}
        accountLabel={workspace.syncAccountLabel ?? null}
        displayName={workspace.syncAccountProfile?.displayName ?? null}
        email={workspace.syncAccountProfile?.email ?? null}
        uid={workspace.syncAccountProfile?.uid ?? null}
        pending={busy}
        outcome={outcome}
        onSelect={() =>
          run(async () => {
            const nextOutcome = await workspace.connectSync(true);
            setOutcome(nextOutcome);
            if (nextOutcome === 'selected') {
              const [nextQueue, nextActions] = await Promise.all([
                workspace.syncQueue(),
                workspace.pendingSyncActions(),
              ]);
              setQueue(nextQueue);
              setActions(nextActions);
              setStatus(
                'Google account connected. Enable Normal or Vault sync tiers below to stage or sync encrypted records.',
              );
            }
          })
        }
        onDisconnect={() =>
          run(async () => {
            finishRetention(false);
            conflictChoice.current?.(null);
            clearTransientSecretsAndState();
            setLocalCandidates([]);
            setPickedNormalId('');
            setVaultUnlocked(null);
            await workspace.disconnectSync();
            setQueue([]);
            setActions([]);
            setOutcome(null);
            setLastSyncedAt(null);
            setStatus('Google account disconnected and Device Only restored.');
          })
        }
      />

      <SyncSettings
        releaseVerified={workspace.syncEnabled}
        accountConnected={workspace.syncSelected}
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
            if (workspace.syncSelected) {
              setQueue(await workspace.syncQueue());
              setActions(await workspace.pendingSyncActions());
              setStatus(
                `${tier === 'NORMAL' ? 'Normal' : 'Vault'} tier encrypted sync enabled for this session.`,
              );
            } else {
              setQueue([]);
              setActions([]);
              setStatus(
                `${tier === 'NORMAL' ? 'Normal' : 'Vault'} tier revoked locally; session returned to Device Only.`,
              );
            }
          })
        }
      />

      {workspace.syncSelected ? (
        <section aria-label="Sync operations" className="vl-sync-ops">
          {/* Live Sync Status & Manual Sync Now Trigger */}
          <div className="vl-card vl-sync-card vl-sync-summary">
            <div className="vl-sync-card__header">
              <div>
                <h3 className="vl-heading-card">Live sync status</h3>
                <p className="vl-sync-card__lead">
                  {lastSyncedAt
                    ? `Last synced at ${lastSyncedAt}. Uploads run only when you trigger Sync now or dispatch a queued revision.`
                    : 'Manual foreground sync only—no background uploads run automatically.'}
                </p>
              </div>
              <UiButton
                variant="primary"
                icon="refresh"
                busy={busy}
                disabled={busy || (!tiers.normal && !tiers.vault)}
                onClick={handleSyncNowClick}
              >
                Sync now
              </UiButton>
            </div>

            <div className="vl-sync-summary__pills">
              <UiStatusPill
                label={tiers.normal ? 'Normal: active' : 'Normal: off'}
                tone={tiers.normal ? 'cloud' : 'neutral'}
              />
              <UiStatusPill
                label={tiers.vault ? 'Vault: active' : 'Vault: off'}
                tone={tiers.vault ? 'vault' : 'neutral'}
              />
              <UiStatusPill
                label={`${pendingCount} pending`}
                tone={pendingCount > 0 ? 'cloud' : 'neutral'}
              />
              <UiStatusPill
                label={`${confirmedCount} synced`}
                tone={confirmedCount > 0 ? 'privacy' : 'neutral'}
              />
              {conflictCount > 0 ? (
                <UiStatusPill
                  label={`${conflictCount} conflict${conflictCount === 1 ? '' : 's'}`}
                  tone="danger"
                />
              ) : null}
              {uncertainCount > 0 ? (
                <UiStatusPill
                  label={`${uncertainCount} uncertain`}
                  tone="warning"
                />
              ) : null}
              {actions.length > 0 ? (
                <UiStatusPill
                  label={`${actions.length} remote action${actions.length === 1 ? '' : 's'}`}
                  tone="warning"
                />
              ) : null}
            </div>
          </div>

          <UiDialog
            open={syncNowDialogOpen}
            onClose={() => {
              setSyncNowDialogOpen(false);
              setSyncNowSecret('');
            }}
            title="Authorize Normal encrypted sync"
            description="Enter your Normal recovery secret to verify and dispatch queued Normal encrypted revisions to Cloud Firestore."
            footer={
              <UiButton
                variant="outline"
                onClick={() => {
                  setSyncNowDialogOpen(false);
                  setSyncNowSecret('');
                }}
              >
                Cancel
              </UiButton>
            }
          >
            <form
              className="vl-sync-form"
              onSubmit={event => {
                event.preventDefault();
                const secret = syncNowSecret;
                setSyncNowSecret('');
                setSyncNowDialogOpen(false);
                void run(async () => {
                  await executeSyncNow(secret);
                });
              }}
            >
              <UiPasswordInput
                label="Normal recovery secret"
                name="syncNowSecret"
                autoComplete="off"
                required
                disabled={busy}
                value={syncNowSecret}
                onChange={event => setSyncNowSecret(event.currentTarget.value)}
              />
              <div className="vl-sync-card__actions">
                <UiButton type="submit" variant="primary" disabled={busy}>
                  Verify and sync now
                </UiButton>
              </div>
            </form>
          </UiDialog>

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
                        ? 'Recovery material retained, local key initialized, and writer provisioned.'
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
                  <div className="vl-sync-card__actions">
                    <UiButton
                      type="button"
                      variant="outline"
                      icon="copy"
                      onClick={() => {
                        void navigator.clipboard?.writeText(retention.secret).then(
                          () => setStatus('Recovery secret copied to clipboard.'),
                          () => setStatus('Clipboard unavailable; copy the recovery secret manually.'),
                        );
                      }}
                    >
                      Copy recovery secret
                    </UiButton>
                  </div>
                  <UiTextarea
                    label="Local wrapped key"
                    readOnly
                    value={retention.envelope}
                    minRows={4}
                    className="vl-sync-mono-field"
                  />
                  <div className="vl-sync-card__actions">
                    <UiButton
                      type="button"
                      variant="outline"
                      icon="copy"
                      onClick={() => {
                        void navigator.clipboard?.writeText(retention.envelope).then(
                          () => setStatus('Wrapped key copied to clipboard.'),
                          () => setStatus('Clipboard unavailable; copy the wrapped key manually.'),
                        );
                      }}
                    >
                      Copy wrapped key
                    </UiButton>
                  </div>
                </div>
              ) : null}
            </UiDialog>

            {!selected && canListNormal && tiers.normal ? (
              <div className="vl-sync-picker">
                <div className="vl-sync-card__actions">
                  <UiButton
                    variant="outline"
                    icon="note"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const listed = await workspace.list();
                        const eligible = listed.records.filter(
                          r =>
                            (r.metadata.kind === 'note' || r.metadata.kind === 'chat') &&
                            r.metadata.lineage.length === 0,
                        );
                        setLocalCandidates(eligible);
                        setPickedNormalId(eligible[0]?.metadata.id ?? '');
                        setStatus(
                          eligible.length > 0
                            ? `Loaded ${eligible.length} eligible local Normal record${eligible.length === 1 ? '' : 's'}.`
                            : 'No eligible local Normal notes or chats found yet.',
                        );
                      })
                    }
                  >
                    Load local Normal records
                  </UiButton>
                </div>

                {localCandidates.length > 0 ? (
                  <UiSelect
                    label="Local Normal record to stage"
                    name="normalRecordPicker"
                    value={pickedNormalId}
                    disabled={busy}
                    options={localCandidates.map(item => ({
                      value: item.metadata.id,
                      label: `${item.payload.title || 'Untitled'} (${item.metadata.kind} · rev ${item.metadata.revision})`,
                    }))}
                    onChange={event => setPickedNormalId(event.currentTarget.value)}
                  />
                ) : null}
              </div>
            ) : null}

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
                    if (workspace.syncSelected) {
                      setQueue(await workspace.syncQueue());
                      setActions(await workspace.pendingSyncActions());
                    }
                  });
                }}
              >
                <p className="vl-sync-card__lead">
                  Selected Normal {stageableSelected.metadata.kind}:{' '}
                  <strong>{stageableSelected.payload.title || 'Untitled'}</strong> (revision{' '}
                  <span className="vl-tabular">{stageableSelected.metadata.revision}</span>)
                </p>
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

            {tiers.vault && canOpenVault ? (
              <div className="vl-sync-vault-stage">
                <div className="vl-sync-panel__header">
                  <h4 className="vl-heading-card">Vault tier staging</h4>
                  <UiButton
                    variant="outline"
                    icon={vaultUnlocked ? 'unlock' : 'lock'}
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const vault = await workspace.openVault();
                        const snap = vault.snapshot();
                        setVaultConfigured(snap.configured);
                        setVaultUnlocked(snap.unlocked);
                        if (snap.unlocked) {
                          const list = await vault.list();
                          const eligible = list.filter(
                            item => item.kind === 'note' || item.kind === 'chat',
                          );
                          setVaultCandidates(eligible);
                          setPickedVaultId(eligible[0]?.id ?? '');
                          setStatus(
                            eligible.length > 0
                              ? `Vault unlocked — ${eligible.length} Vault record${eligible.length === 1 ? '' : 's'} ready to stage.`
                              : 'Vault unlocked — no Vault notes or chats to stage yet.',
                          );
                        } else {
                          setStatus(
                            snap.configured
                              ? 'Vault is locked. Enter your Vault password below to stage or sync Vault records.'
                              : 'Create a Vault in the Vault section before staging protected Vault records.',
                          );
                        }
                      })
                    }
                  >
                    Check Vault sync readiness
                  </UiButton>
                </div>

                {vaultUnlocked === false && vaultConfigured ? (
                  <form
                    className="vl-sync-form"
                    onSubmit={event => {
                      event.preventDefault();
                      const password = vaultUnlockPassword;
                      setVaultUnlockPassword('');
                      void run(async () => {
                        const vault = await workspace.openVault();
                        await vault.unlock(password, false);
                        setVaultUnlocked(true);
                        const list = await vault.list();
                        const eligible = list.filter(
                          item => item.kind === 'note' || item.kind === 'chat',
                        );
                        setVaultCandidates(eligible);
                        setPickedVaultId(eligible[0]?.id ?? '');
                        setStatus('Vault unlocked for encrypted Vault sync operations.');
                      });
                    }}
                  >
                    <UiPasswordInput
                      label="Vault password"
                      name="vaultUnlockPassword"
                      autoComplete="off"
                      required
                      disabled={busy}
                      value={vaultUnlockPassword}
                      onChange={event => setVaultUnlockPassword(event.currentTarget.value)}
                    />
                    <div className="vl-sync-card__actions">
                      <UiButton type="submit" variant="secondary" disabled={busy}>
                        Unlock Vault for sync
                      </UiButton>
                    </div>
                  </form>
                ) : null}

                {vaultUnlocked && vaultCandidates.length > 0 ? (
                  <form
                    className="vl-sync-form"
                    onSubmit={event => {
                      event.preventDefault();
                      const target = vaultCandidates.find(item => item.id === pickedVaultId);
                      if (!target) return;
                      if (
                        !window.confirm(
                          'Stage this exact Vault revision for encrypted sync? Vault secrets never leave encrypted protection.',
                        )
                      ) {
                        return;
                      }
                      void run(async () => {
                        await workspace.stageVaultSync(target.id, target.revision, true);
                        await onChanged?.();
                        setVaultCandidates([]);
                        setPickedVaultId('');
                        setStatus(
                          'Encrypted Vault revision staged. Reconnect and opt in before dispatch.',
                        );
                        if (workspace.syncSelected) {
                          setQueue(await workspace.syncQueue());
                          setActions(await workspace.pendingSyncActions());
                        }
                      });
                    }}
                  >
                    <UiSelect
                      label="Vault record to stage"
                      name="vaultRecordPicker"
                      value={pickedVaultId}
                      disabled={busy}
                      options={vaultCandidates.map(item => ({
                        value: item.id,
                        label: `${item.title || 'Untitled'} (${item.kind} · rev ${item.revision})`,
                      }))}
                      onChange={event => setPickedVaultId(event.currentTarget.value)}
                    />
                    <div className="vl-sync-card__actions">
                      <UiButton type="submit" variant="secondary" disabled={busy}>
                        Stage selected Vault record
                      </UiButton>
                    </div>
                  </form>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* Panel 2: Encrypted Outbox Queue */}
          <div className="vl-card vl-sync-panel">
            <div className="vl-sync-panel__header">
              <h3 className="vl-heading-card">Encrypted outbox queue</h3>
              <UiButton
                variant="outline"
                icon="refresh"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const nextQueue = await workspace.syncQueue();
                    setQueue(nextQueue);
                    setStatus(
                      `Encrypted queue refreshed (${nextQueue.length} item${nextQueue.length === 1 ? '' : 's'}).`,
                    );
                  })
                }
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
                        if (workspace.syncSelected) {
                          setQueue(await workspace.syncQueue());
                        }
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
                        const stamp = new Date().toLocaleTimeString();
                        setLastSyncedAt(stamp);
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
                  void run(async () => {
                    const nextActions = await workspace.pendingSyncActions();
                    setActions(nextActions);
                    setStatus(
                      `Pending remote actions refreshed (${nextActions.length} item${nextActions.length === 1 ? '' : 's'}).`,
                    );
                  })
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

            <details className="vl-analytics-details">
              <summary className="vl-analytics-details__summary">
                Manual cleanup by intent ID
              </summary>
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
                    setActions(await workspace.pendingSyncActions());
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
            </details>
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
                  const parsedEnvelope: unknown = JSON.parse(wrapper);
                  if (
                    !window.confirm(
                      'Read and verify the entire bounded remote snapshot? Nothing is uploaded.',
                    )
                  ) {
                    return;
                  }
                  const result = await workspace.recoverRemoteSync(
                    tier,
                    parsedEnvelope,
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
