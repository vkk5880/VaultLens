import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { BackupPanel } from './BackupPanel';
import { StorageDashboard } from './StorageDashboard';
import { UiButton } from './UiButton';
import { UiToastStatus } from './UiFeedback';
import { UiDialog } from './UiOverlay';
import './settings.css';

export interface WorkspaceStorageProps {
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  onRecoverCleanup?: (() => Promise<void>) | undefined;
  onRepairIndex?: (() => Promise<void>) | undefined;
  maintenanceBusy?: boolean | undefined;
  maintenanceStatus?: string | undefined;
  maintenanceWarning?: boolean | undefined;
}

interface RemoveConfirmState {
  count: number;
  resolve: (approved: boolean) => void;
}

export function WorkspaceStorage({
  workspace,
  onChanged,
  onRecoverCleanup,
  onRepairIndex,
  maintenanceBusy = false,
  maintenanceStatus,
  maintenanceWarning = false,
}: WorkspaceStorageProps) {
  const [usage, setUsage] = useState<number | null>(null);
  const [quota, setQuota] = useState<number | null>(null);
  const [persisted, setPersisted] = useState(false);
  const [status, setStatus] = useState('');
  const [activity, setActivity] =
    useState<Awaited<ReturnType<LocalWorkspace['storageActivity']>> | undefined>();
  const [showBackup, setShowBackup] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [internalMaintenanceBusy, setInternalMaintenanceBusy] = useState(false);
  const [internalMaintenanceStatus, setInternalMaintenanceStatus] = useState('');
  const [internalMaintenanceWarning, setInternalMaintenanceWarning] = useState(false);
  const maintenanceFlightRef = useRef(false);
  const [removeConfirm, setRemoveConfirm] = useState<RemoveConfirmState | null>(null);
  const pendingConfirmRef = useRef<RemoveConfirmState | null>(null);
  pendingConfirmRef.current = removeConfirm;

  useEffect(() => {
    let active = true;
    const storageApi = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!storageApi?.estimate || !storageApi?.persisted) {
      return () => {
        active = false;
      };
    }
    void Promise.all([storageApi.estimate(), storageApi.persisted()])
      .then(([estimate, granted]) => {
        if (active) {
          setUsage(estimate.usage ?? null);
          setQuota(estimate.quota ?? null);
          setPersisted(granted);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [workspace]);

  useEffect(() => {
    return () => {
      pendingConfirmRef.current?.resolve(false);
      pendingConfirmRef.current = null;
    };
  }, [workspace]);

  const confirmRemoveListed = (count: number) =>
    new Promise<boolean>(resolve => {
      setRemoveConfirm({ count, resolve });
    });

  const settleRemoveConfirm = (approved: boolean) => {
    const currentConfirm = pendingConfirmRef.current;
    pendingConfirmRef.current = null;
    setRemoveConfirm(null);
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
        onRequestPersistence={async () => {
          const storageApi = typeof navigator !== 'undefined' ? navigator.storage : undefined;
          if (!storageApi?.persist) {
            setStatus('Persistence request unavailable.');
            return;
          }
          try {
            setPersisted(await storageApi.persist());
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
          setFile(selected);
          setStatus('');
        }}
      />

      {showBackup && <BackupPanel workspace={workspace} onClose={() => setShowBackup(false)} />}

      {file && (
        <form
          onSubmit={event => {
            event.preventDefault();
            if (busy) return;
            const data = new FormData(event.currentTarget);
            const password = String(data.get('backup-password') ?? '');
            const source = String(data.get('source-password') ?? '');
            event.currentTarget.reset();
            setBusy(true);
            setStatus('Authenticating backup…');
            void workspace
              .restoreBackup(
                file,
                password,
                source,
                async (count, conflicts) =>
                  conflicts === 0 &&
                  window.confirm(
                    'Restore ' +
                      count +
                      ' records or deletion markers locally? Existing records will not be overwritten.',
                  ),
              )
              .then(async result => {
                setFile(null);
                await onChanged();
                setStatus(
                  'Restored ' +
                    result.count +
                    ' local records and ' +
                    result.tombstones +
                    ' deletion markers.',
                );
              })
              .catch(() =>
                setStatus(
                  'Restore refused: invalid backup, locked Vault, conflict, or unavailable recovery.',
                ),
              )
              .finally(() => setBusy(false));
          }}
        >
          <label>
            Backup password
            <input name="backup-password" type="password" autoComplete="off" required disabled={busy} />
          </label>
          <label>
            Source Vault password (Vault backups only)
            <input name="source-password" type="password" autoComplete="off" disabled={busy} />
          </label>
          <button disabled={busy}>Verify and restore</button>
          <button type="button" disabled={busy} onClick={() => setFile(null)}>
            Cancel
          </button>
        </form>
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
    </div>
  );
}
