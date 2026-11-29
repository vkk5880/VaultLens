import { useCallback, useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { BackupPanel } from './BackupPanel';
import { StorageDashboard, type StorageMetrics } from './StorageDashboard';
import { UiButton } from './UiButton';
import { UiBanner, UiToastStatus } from './UiFeedback';
import { UiPasswordInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './settings.css';

export interface WorkspaceStorageProps {
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  onRecoverCleanup?: (() => Promise<void>) | undefined;
  onRepairIndex?: (() => Promise<void>) | undefined;
  maintenanceBusy?: boolean | undefined;
  maintenanceStatus?: string | undefined;
  maintenanceWarning?: boolean | undefined;
  view?: 'full' | 'backup' | undefined;
}

interface ConfirmDialogState {
  count: number;
  resolve: (approved: boolean) => void;
}

function formatBackupSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) {
    return `${Math.max(0, Math.round(bytes))} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function WorkspaceStorage({
  workspace,
  onChanged,
  onRecoverCleanup,
  onRepairIndex,
  maintenanceBusy = false,
  maintenanceStatus,
  maintenanceWarning = false,
  view = 'full',
}: WorkspaceStorageProps) {
  const [usage, setUsage] = useState<number | null>(null);
  const [quota, setQuota] = useState<number | null>(null);
  const [persisted, setPersisted] = useState(false);
  const [metrics, setMetrics] = useState<StorageMetrics | undefined>(undefined);
  const [status, setStatus] = useState('');
  const [activity, setActivity] =
    useState<Awaited<ReturnType<LocalWorkspace['storageActivity']>> | undefined>();
  const [showBackup, setShowBackup] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileHeader, setFileHeader] = useState<{ tier: 'NORMAL' | 'VAULT' } | null>(null);
  const [restoreVaultUnlockPassword, setRestoreVaultUnlockPassword] = useState('');
  const [restoreBackupPassword, setRestoreBackupPassword] = useState('');
  const [restoreSourcePassword, setRestoreSourcePassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [internalMaintenanceBusy, setInternalMaintenanceBusy] = useState(false);
  const [internalMaintenanceStatus, setInternalMaintenanceStatus] = useState('');
  const [internalMaintenanceWarning, setInternalMaintenanceWarning] = useState(false);
  const maintenanceFlightRef = useRef(false);
  const lastRestoreConflictsRef = useRef(0);
  const mountedRef = useRef(true);

  const [removeConfirm, setRemoveConfirm] = useState<ConfirmDialogState | null>(null);
  const pendingRemoveRef = useRef<ConfirmDialogState | null>(null);
  pendingRemoveRef.current = removeConfirm;

  const [restoreConfirm, setRestoreConfirm] = useState<ConfirmDialogState | null>(null);
  const pendingRestoreRef = useRef<ConfirmDialogState | null>(null);
  pendingRestoreRef.current = restoreConfirm;

  const refreshStorageOverview = useCallback(async () => {
    const storageApi = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (storageApi?.estimate && storageApi?.persisted) {
      try {
        const [estimate, granted] = await Promise.all([
          storageApi.estimate(),
          storageApi.persisted(),
        ]);
        if (mountedRef.current) {
          setUsage(estimate.usage ?? null);
          setQuota(estimate.quota ?? null);
          setPersisted(granted);
        }
      } catch {
        // Keep previous estimate if storage estimate is temporarily unavailable.
      }
    }

    if (typeof workspace.list !== 'function') {
      return;
    }

    try {
      const listResult = await workspace.list();
      if (!mountedRef.current) return;

      let notes = 0;
      let documents = 0;
      let datasets = 0;
      let attachments = 0;
      let chats = 0;
      let otherRecords = 0;

      for (const record of listResult.records) {
        switch (record.metadata.kind) {
          case 'note':
            notes++;
            break;
          case 'document': {
            documents++;
            const fields = record.payload.fields as { attachmentIds?: unknown };
            if (Array.isArray(fields.attachmentIds)) {
              attachments += fields.attachmentIds.length;
            }
            break;
          }
          case 'dataset':
            datasets++;
            attachments++;
            break;
          case 'chat':
            chats++;
            break;
          default:
            otherRecords++;
            break;
        }
      }

      let vaultStatus: StorageMetrics['vaultStatus'] = 'unavailable';
      let vaultRecords: number | undefined;
      if (typeof workspace.openVault === 'function') {
        try {
          const vault = await workspace.openVault();
          const snap = vault.snapshot?.();
          if (snap) {
            if (!snap.configured) {
              vaultStatus = 'not-configured';
            } else if (snap.unlocked) {
              vaultStatus = 'unlocked';
              if (typeof vault.list === 'function') {
                const items = await vault.list(false).catch(() => null);
                if (items) vaultRecords = items.length;
              }
            } else {
              vaultStatus = 'locked';
            }
          }
        } catch {
          vaultStatus = 'unavailable';
        }
      }

      if (mountedRef.current) {
        setMetrics({
          notes,
          documents,
          datasets,
          attachments,
          chats,
          otherRecords,
          totalNormalRecords: listResult.records.length,
          partial: listResult.partial,
          vaultStatus,
          vaultRecords,
        });
      }
    } catch {
      // Preserve existing metrics if list fails temporarily.
    }
  }, [workspace]);

  useEffect(() => {
    mountedRef.current = true;
    let disposed = false;
    let unsubVault: (() => void) | undefined;
    const unsubSync =
      typeof workspace.syncSubscribe === 'function'
        ? workspace.syncSubscribe(() => {
            void refreshStorageOverview();
          })
        : () => {};

    if (typeof workspace.openVault === 'function') {
      void workspace
        .openVault()
        .then(vault => {
          if (!disposed && typeof vault.subscribe === 'function') {
            unsubVault = vault.subscribe(() => {
              void refreshStorageOverview();
            });
          }
        })
        .catch(() => {});
    }

    void refreshStorageOverview();
    return () => {
      disposed = true;
      mountedRef.current = false;
      unsubVault?.();
      unsubSync();
    };
  }, [workspace, refreshStorageOverview]);

  useEffect(() => {
    return () => {
      pendingRemoveRef.current?.resolve(false);
      pendingRemoveRef.current = null;
      pendingRestoreRef.current?.resolve(false);
      pendingRestoreRef.current = null;
      setRestoreBackupPassword('');
      setRestoreSourcePassword('');
    };
  }, [workspace]);

  const confirmRemoveListed = (count: number) =>
    new Promise<boolean>(resolve => {
      setRemoveConfirm({ count, resolve });
    });

  const settleRemoveConfirm = (approved: boolean) => {
    const currentConfirm = pendingRemoveRef.current;
    pendingRemoveRef.current = null;
    setRemoveConfirm(null);
    currentConfirm?.resolve(approved);
  };

  const confirmRestore = (count: number, conflicts: number) => {
    lastRestoreConflictsRef.current = conflicts;
    if (conflicts !== 0) {
      return Promise.resolve(false);
    }
    return new Promise<boolean>(resolve => {
      setRestoreConfirm({ count, resolve });
    });
  };

  const settleRestoreConfirm = (approved: boolean) => {
    const currentConfirm = pendingRestoreRef.current;
    pendingRestoreRef.current = null;
    setRestoreConfirm(null);
    currentConfirm?.resolve(approved);
  };

  const handleRecoverCleanup = async () => {
    if (onRecoverCleanup) {
      await onRecoverCleanup();
      return;
    }
    if (maintenanceFlightRef.current || maintenanceBusy || busy) return;
    maintenanceFlightRef.current = true;
    setInternalMaintenanceBusy(true);
    setInternalMaintenanceStatus('');
    setInternalMaintenanceWarning(false);
    try {
      const result = await workspace.recoverCleanup();
      await onChanged();
      void refreshStorageOverview();
      if (result.pending > 0) {
        setInternalMaintenanceStatus(`Local cleanup still pending (${result.pending}).`);
        setInternalMaintenanceWarning(true);
      } else {
        setInternalMaintenanceStatus('Local cleanup recovered.');
      }
    } catch {
      setInternalMaintenanceStatus('Cleanup unavailable.');
      setInternalMaintenanceWarning(true);
    } finally {
      maintenanceFlightRef.current = false;
      setInternalMaintenanceBusy(false);
    }
  };

  const handleRepairIndex = async () => {
    if (onRepairIndex) {
      await onRepairIndex();
      return;
    }
    if (maintenanceFlightRef.current || maintenanceBusy || busy) return;
    maintenanceFlightRef.current = true;
    setInternalMaintenanceBusy(true);
    setInternalMaintenanceStatus('');
    setInternalMaintenanceWarning(false);
    try {
      const result = await workspace.repairIndex();
      if (result.partial) {
        setInternalMaintenanceStatus('Index recovery incomplete; some results may be missing.');
        setInternalMaintenanceWarning(true);
      } else {
        setInternalMaintenanceStatus('Local index recovery completed.');
      }
    } catch {
      setInternalMaintenanceStatus('Index recovery unavailable.');
      setInternalMaintenanceWarning(true);
    } finally {
      maintenanceFlightRef.current = false;
      setInternalMaintenanceBusy(false);
    }
  };

  const effectiveMaintenanceBusy = maintenanceBusy || internalMaintenanceBusy || busy;
  const effectiveMaintenanceStatus = maintenanceStatus ?? internalMaintenanceStatus;
  const effectiveMaintenanceWarning = maintenanceWarning || internalMaintenanceWarning;

  const removeDisabledReason = workspace.onlineAllowed
    ? 'Disabled while an online session is permitted. Return to Device Only first.'
    : showBackup
      ? 'Close the active backup session before removing listed Normal records.'
      : busy
        ? 'Another storage operation is in progress.'
        : undefined;

  return (
    <div className="vl-storage-stack">
      <StorageDashboard
        usage={usage}
        quota={quota}
        persisted={persisted}
        recoveryEnabled={workspace.recoveryEnabled && !busy}
        metrics={metrics}
        view={view}
        onRequestPersistence={async () => {
          const storageApi = typeof navigator !== 'undefined' ? navigator.storage : undefined;
          if (!storageApi?.persist) {
            setStatus('Persistence request unavailable.');
            return;
          }
          try {
            const granted = await storageApi.persist();
            setPersisted(granted);
            setStatus(
              granted
                ? 'Persistent browser storage granted.'
                : 'Browser declined persistent storage request.',
            );
            void refreshStorageOverview();
          } catch {
            setStatus('Persistence request unavailable.');
          }
        }}
        {...(activity === undefined ? {} : { activity })}
        {...(busy
          ? {}
          : {
              onActivity: async () => {
                try {
                  setActivity(await workspace.storageActivity());
                } catch {
                  setActivity(undefined);
                  setStatus('Privacy activity unavailable.');
                }
              },
            })}
        {...(busy || showBackup || workspace.onlineAllowed
          ? { removeListedDisabledReason: removeDisabledReason }
          : {
              onRemoveListed: async () => {
                setBusy(true);
                try {
                  const result = await workspace.removeListedNormal(confirmRemoveListed);
                  await onChanged();
                  void refreshStorageOverview();
                  setStatus(
                    'Local removals: ' +
                      result.removed +
                      '. Cleanup pending: ' +
                      result.pending +
                      '. Not removed or changed: ' +
                      result.failed +
                      '.',
                  );
                } catch {
                  setStatus('Local removal refused or unavailable.');
                } finally {
                  setBusy(false);
                }
              },
            })}
        onRecoverCleanup={handleRecoverCleanup}
        onRepairIndex={handleRepairIndex}
        maintenanceBusy={effectiveMaintenanceBusy}
        maintenanceStatus={effectiveMaintenanceStatus}
        maintenanceWarning={effectiveMaintenanceWarning}
        onBackup={async () => {
          setShowBackup(true);
          setStatus('');
        }}
        onRestore={async selected => {
          setRestoreBackupPassword('');
          setRestoreSourcePassword('');
          setRestoreVaultUnlockPassword('');
          lastRestoreConflictsRef.current = 0;
          setFile(selected);
          setFileHeader(null);
          setStatus('');
          try {
            const header = workspace.inspectBackup ? await workspace.inspectBackup(selected) : null;
            if (mountedRef.current && header) {
              setFileHeader({ tier: header.tier });
            }
          } catch {
            if (mountedRef.current) {
              setStatus('Selected file is not a valid .vlbak archive.');
            }
          }
        }}
      />

      {showBackup && (
        <BackupPanel
          workspace={workspace}
          onClose={() => {
            setShowBackup(false);
            void refreshStorageOverview();
          }}
        />
      )}

      {file && (
        <section aria-label="Restore encrypted backup" className="vl-card vl-storage-card">
          <div className="vl-storage-card__header">
            <h3 className="vl-heading-card">Verify and restore backup</h3>
            <UiStatusPill
              label={`${file.name} · ${formatBackupSize(file.size)}${fileHeader ? ` · ${fileHeader.tier}` : ''}`}
              tone="neutral"
              icon="lock"
              className="vl-tabular"
            />
          </div>

          <UiBanner
            tone="info"
            message="Conflict-zero additive restore: Existing records will not be overwritten."
          />

          {fileHeader?.tier === 'VAULT' && metrics?.vaultStatus === 'locked' && (
            <div className="vl-backup-vault-unlock">
              <UiBanner
                tone="warning"
                message="Destination Vault is locked. Unlock your destination Vault below before restoring a Vault backup."
              />
              <div className="vl-backup-step__controls">
                <UiPasswordInput
                  label="Destination Vault password"
                  name="restore-vault-unlock"
                  autoComplete="off"
                  disabled={busy}
                  value={restoreVaultUnlockPassword}
                  onChange={event => setRestoreVaultUnlockPassword(event.target.value)}
                />
                <UiButton
                  type="button"
                  variant="secondary"
                  icon="unlock"
                  busy={busy}
                  disabled={busy || !restoreVaultUnlockPassword}
                  onClick={() => {
                    const secret = restoreVaultUnlockPassword;
                    setRestoreVaultUnlockPassword('');
                    setBusy(true);
                    setStatus('');
                    void (async () => {
                      try {
                        const vault = await workspace.openVault();
                        await vault.unlock(secret, false);
                        await refreshStorageOverview();
                        setStatus('Destination Vault unlocked for restore.');
                      } catch {
                        setStatus('Destination Vault unlock failed. Check your Vault password.');
                      } finally {
                        setBusy(false);
                      }
                    })();
                  }}
                >
                  Unlock destination Vault
                </UiButton>
              </div>
            </div>
          )}

          <form
            className="vl-backup-form"
            onSubmit={event => {
              event.preventDefault();
              if (busy) return;
              const password = restoreBackupPassword;
              const source = restoreSourcePassword;
              lastRestoreConflictsRef.current = 0;
              setRestoreBackupPassword('');
              setRestoreSourcePassword('');
              setBusy(true);
              setStatus('Authenticating backup…');
              void workspace
                .restoreBackup(file, password, source, confirmRestore)
                .then(async result => {
                  setFile(null);
                  setFileHeader(null);
                  await onChanged();
                  void refreshStorageOverview();
                  setStatus(
                    'Restored ' +
                      result.count +
                      ' local records and ' +
                      result.tombstones +
                      ' deletion markers.',
                  );
                })
                .catch(error => {
                  if (lastRestoreConflictsRef.current > 0) {
                    setStatus(
                      `Restore refused: ${lastRestoreConflictsRef.current} record${lastRestoreConflictsRef.current === 1 ? '' : 's'} or deletion marker${lastRestoreConflictsRef.current === 1 ? '' : 's'} already exist locally (existing records are never overwritten).`,
                    );
                    return;
                  }
                  const code = error instanceof Error ? error.message : '';
                  if (code === 'CONFLICT') {
                    setStatus(
                      'Restore refused: one or more records or deletion markers already exist locally (existing records are never overwritten).',
                    );
                  } else if (code === 'SAME_VAULT_NAMESPACE') {
                    setStatus(
                      'Restore refused: Vault backups can only be restored into a different or newly initialized destination Vault, not the same Vault that exported them.',
                    );
                  } else if (code === 'STORAGE_FULL' || code === 'QUOTA') {
                    setStatus('Restore refused: local storage quota exceeded.');
                  } else {
                    setStatus(
                      'Restore refused: invalid backup, wrong password, locked Vault, or unavailable recovery.',
                    );
                  }
                })
                .finally(() => setBusy(false));
            }}
          >
            <UiPasswordInput
              label="Backup password"
              name="backup-password"
              autoComplete="off"
              required
              disabled={busy}
              value={restoreBackupPassword}
              onChange={event => setRestoreBackupPassword(event.target.value)}
            />
            {(!fileHeader || fileHeader.tier === 'VAULT') && (
              <UiPasswordInput
                label="Source Vault password (Vault backups only)"
                name="source-password"
                autoComplete="off"
                required={fileHeader?.tier === 'VAULT'}
                disabled={busy}
                value={restoreSourcePassword}
                onChange={event => setRestoreSourcePassword(event.target.value)}
              />
            )}
            <div className="vl-settings__actions">
              <UiButton type="submit" variant="primary" icon="lock" busy={busy} disabled={busy}>
                Verify and restore
              </UiButton>
              <UiButton
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setRestoreBackupPassword('');
                  setRestoreSourcePassword('');
                  setRestoreVaultUnlockPassword('');
                  setFile(null);
                  setFileHeader(null);
                  setStatus('');
                }}
              >
                Cancel
              </UiButton>
            </div>
          </form>
        </section>
      )}

      <UiToastStatus message={status} tone="neutral" />

      <UiDialog
        open={removeConfirm !== null}
        onClose={() => settleRemoveConfirm(false)}
        title={`Remove ${removeConfirm?.count ?? 0} listed local Normal records?`}
        description="This permanently removes the listed Normal records from this browser. Vault records, remote copies, and earlier .vlbak backups are not deleted by this action."
        footer={
          <>
            <UiButton variant="outline" onClick={() => settleRemoveConfirm(false)}>
              Cancel
            </UiButton>
            <UiButton
              variant="destructive"
              icon="trash"
              onClick={() => settleRemoveConfirm(true)}
            >
              Remove {removeConfirm?.count ?? 0} Normal records
            </UiButton>
          </>
        }
      />

      <UiDialog
        open={restoreConfirm !== null}
        onClose={() => settleRestoreConfirm(false)}
        title={`Restore ${restoreConfirm?.count ?? 0} verified items?`}
        description="Restore these records or deletion markers locally? Existing records will not be overwritten."
        footer={
          <>
            <UiButton variant="outline" onClick={() => settleRestoreConfirm(false)}>
              Cancel
            </UiButton>
            <UiButton variant="primary" icon="lock" onClick={() => settleRestoreConfirm(true)}>
              Restore locally
            </UiButton>
          </>
        }
      />
    </div>
  );
}
