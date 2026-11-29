import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiButton } from './UiButton';
import { UiBanner, UiToastStatus } from './UiFeedback';
import { UiPasswordInput, UiSelect } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './settings.css';

type Tier = 'NORMAL' | 'VAULT';
type Item = Awaited<ReturnType<LocalWorkspace['backupCandidates']>>[number];

export interface BackupPanelProps {
  workspace: LocalWorkspace;
  onClose: () => void;
}

export function BackupPanel({ workspace, onClose }: BackupPanelProps) {
  const [tier, setTier] = useState<Tier>('NORMAL');
  const [items, setItems] = useState<Item[]>([]);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [history, setHistory] = useState(false);
  const [secrets, setSecrets] = useState(false);
  const [password, setPassword] = useState('');
  const [vaultPassword, setVaultPassword] = useState('');
  const [vaultSnap, setVaultSnap] = useState<{ configured: boolean; unlocked: boolean } | null>(null);
  const [vaultBusy, setVaultBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [sessionDialogOpen, setSessionDialogOpen] = useState(false);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [sessionAuthorized, setSessionAuthorized] = useState(false);

  const generation = useRef(0);
  const pendingExportPassword = useRef('');

  useEffect(() => {
    let disposed = false;
    let unsubscribe: (() => void) | undefined;
    const clear = () => {
      generation.current++;
      setItems([]);
      setHasLoaded(false);
      setSelected([]);
      setSecrets(false);
    };
    const unsubSync = workspace.syncSubscribe(clear);
    void workspace
      .openVault()
      .then(vault => {
        if (disposed) return;
        const syncSnap = () => {
          const snap = typeof vault.snapshot === 'function' ? vault.snapshot() : null;
          setVaultSnap(snap ? { configured: snap.configured, unlocked: snap.unlocked } : null);
        };
        syncSnap();
        unsubscribe = vault.subscribe(() => {
          clear();
          syncSnap();
        });
      })
      .catch(() => {});
    return () => {
      disposed = true;
      generation.current++;
      pendingExportPassword.current = '';
      setVaultPassword('');
      unsubscribe?.();
      unsubSync();
      void workspace.endBackupSession().catch(() => {});
    };
  }, [workspace]);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setStatus('');
    try {
      await action();
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'BUSY') {
        setStatus('Another workspace session is currently active. Finish it before starting a backup.');
      } else if (code === 'QUOTA') {
        setStatus('Selected backup exceeds the portable archive size limit.');
      } else if (code === 'STALE_OPERATION' || code === 'CONFLICT') {
        setStatus('Records changed while preparing backup. Reload selection and try again.');
      } else {
        setStatus('Backup unavailable, locked, or permission denied.');
      }
    } finally {
      setBusy(false);
    }
  };

  const eligibleItems = items.filter(item => item.kind !== 'secret' || secrets);
  const passwordTooShort = password.length > 0 && password.trim().length < 12;
  const passwordTooLong = new TextEncoder().encode(password).length > 1024;
  const passwordValid = password.trim().length >= 12 && !passwordTooLong;

  return (
    <section
      aria-label="Encrypted backup selection"
      className="vl-card vl-storage-card vl-backup-stepper"
    >
      <div className="vl-storage-card__header">
        <h3 className="vl-heading-card">Portable encrypted backup</h3>
        <UiStatusPill
          label={sessionAuthorized ? 'Backup session active' : 'Device Only active'}
          tone={sessionAuthorized ? 'warning' : 'privacy'}
          icon={sessionAuthorized ? 'lock' : 'shield'}
        />
      </div>

      <p className="vl-settings__lead">
        Only explicitly permitted records and eligible deletion markers are available. Select all
        exact source records for derived content. History and secrets require separate approval.
        Device Only must be explicitly paused for export.
      </p>

      <div className="vl-backup-step">
        <div className="vl-backup-step__header">
          <span className="vl-backup-step__num vl-tabular">1</span>
          <h4 className="vl-heading-card">Authorize session</h4>
        </div>
        <div className="vl-settings__actions">
          <UiButton
            variant="secondary"
            icon="lock"
            disabled={busy}
            onClick={() => setSessionDialogOpen(true)}
          >
            Start backup session
          </UiButton>
        </div>
      </div>

      <div className="vl-backup-step">
        <div className="vl-backup-step__header">
          <span className="vl-backup-step__num vl-tabular">2</span>
          <h4 className="vl-heading-card">Select tier &amp; eligible records</h4>
        </div>

        <div className="vl-backup-step__controls">
          <UiSelect
            label="Storage tier"
            value={tier}
            disabled={busy}
            onChange={event => {
              setTier(event.target.value === 'VAULT' ? 'VAULT' : 'NORMAL');
              setItems([]);
              setHasLoaded(false);
              setSelected([]);
              setSecrets(false);
            }}
            options={[
              { value: 'NORMAL', label: 'Normal' },
              { value: 'VAULT', label: 'Vault' },
            ]}
          />
          <UiButton
            variant="outline"
            icon="refresh"
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const ticket = ++generation.current;
                const rows = await workspace.backupCandidates(tier);
                if (ticket === generation.current) {
                  setItems(rows);
                  setHasLoaded(true);
                  setSelected([]);
                }
              })
            }
          >
            Load eligible selection
          </UiButton>
        </div>

        {hasLoaded && items.length === 0 && (
          <p className="vl-settings__lead" role="status">
            {tier === 'VAULT'
              ? 'No export-eligible Vault items found. Unlock Vault and enable encrypted backup permission on the items you want to export.'
              : 'No export-eligible Normal records found. Only records whose privacy policy permits encrypted backup (and eligible deletion markers) appear here.'}
          </p>
        )}

        {tier === 'VAULT' && vaultSnap && vaultSnap.configured && !vaultSnap.unlocked && (
          <div className="vl-backup-vault-unlock">
            <UiBanner
              tone="warning"
              message="Starting a backup session locks the Vault. Unlock your Vault below without leaving this screen to list and export Vault records."
            />
            <div className="vl-backup-step__controls">
              <UiPasswordInput
                label="Vault unlock password"
                name="backupVaultPassword"
                autoComplete="off"
                disabled={busy || vaultBusy}
                value={vaultPassword}
                onChange={event => setVaultPassword(event.target.value)}
              />
              <UiButton
                type="button"
                variant="secondary"
                icon="unlock"
                busy={vaultBusy}
                disabled={busy || vaultBusy || !vaultPassword}
                onClick={() => {
                  const secret = vaultPassword;
                  setVaultPassword('');
                  setVaultBusy(true);
                  setStatus('');
                  void (async () => {
                    try {
                      const vault = await workspace.openVault();
                      await vault.unlock(secret, false);
                      const snap = typeof vault.snapshot === 'function' ? vault.snapshot() : null;
                      setVaultSnap(snap ? { configured: snap.configured, unlocked: snap.unlocked } : null);
                      setStatus('Vault unlocked for backup selection.');
                    } catch {
                      setStatus('Vault unlock failed. Check your Vault password.');
                    } finally {
                      setVaultBusy(false);
                    }
                  })();
                }}
              >
                Unlock Vault for backup
              </UiButton>
            </div>
          </div>
        )}

        {items.length > 0 && (
          <div className="vl-backup-checklist">
            <div className="vl-settings__actions">
              <UiButton
                variant="ghost"
                disabled={busy || eligibleItems.length === 0}
                onClick={() => setSelected(eligibleItems.map(item => item.id))}
              >
                Select all eligible
              </UiButton>
              <UiButton
                variant="ghost"
                disabled={busy || selected.length === 0}
                onClick={() => setSelected([])}
              >
                Clear
              </UiButton>
            </div>
            <div className="vl-backup-items">
              {items.map(item => (
                <label key={item.id} className="vl-backup-check">
                  <input
                    type="checkbox"
                    checked={selected.includes(item.id)}
                    disabled={busy || (item.kind === 'secret' && !secrets)}
                    onChange={event =>
                      setSelected(before =>
                        event.target.checked
                          ? [...before, item.id]
                          : before.filter(id => id !== item.id),
                      )
                    }
                  />
                  <span>
                    {item.title || 'Untitled'} ({item.kind}, revision {item.revision})
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="vl-backup-gates">
          <label className="vl-backup-check">
            <input
              type="checkbox"
              checked={history}
              disabled={busy}
              onChange={event => setHistory(event.target.checked)}
            />
            <span>Include authorized revision history</span>
          </label>
          {tier === 'VAULT' && (
            <label className="vl-backup-check">
              <input
                type="checkbox"
                checked={secrets}
                disabled={busy}
                onChange={event => {
                  const checked = event.target.checked;
                  setSecrets(checked);
                  if (!checked) {
                    setSelected(before =>
                      before.filter(id => items.find(item => item.id === id)?.kind !== 'secret'),
                    );
                  }
                }}
              />
              <span>Separately authorize encrypted secret backup</span>
            </label>
          )}
        </div>
      </div>

      <div className="vl-backup-step">
        <div className="vl-backup-step__header">
          <span className="vl-backup-step__num vl-tabular">3</span>
          <h4 className="vl-heading-card">Encrypt &amp; export</h4>
        </div>

        <UiBanner
          tone="warning"
          message="Keep your backup password and exported .vlbak archive safely. Earlier backups retain their original contents."
        />

        {!sessionAuthorized && (
          <p className="vl-settings__lead">
            Authorize a backup session in Step 1 before exporting an encrypted archive.
          </p>
        )}

        <form
          className="vl-backup-form"
          onSubmit={event => {
            event.preventDefault();
            if (!sessionAuthorized || busy || !selected.length || !passwordValid) return;
            pendingExportPassword.current = password;
            setPassword('');
            setExportDialogOpen(true);
          }}
        >
          <UiPasswordInput
            label="Backup password"
            name="password"
            autoComplete="new-password"
            required
            disabled={busy}
            value={password}
            helperText="Use at least 12 characters (up to 1,024 UTF-8 bytes)."
            error={
              passwordTooShort
                ? 'Backup password must be at least 12 characters.'
                : passwordTooLong
                  ? 'Backup password exceeds 1,024 UTF-8 bytes.'
                  : undefined
            }
            onChange={event => setPassword(event.target.value)}
          />
          <div className="vl-settings__actions">
            <UiButton
              type="submit"
              variant="primary"
              icon="lock"
              busy={busy}
              disabled={!sessionAuthorized || busy || !selected.length || !passwordValid}
            >
              Export selected records
            </UiButton>
            <UiButton
              variant="outline"
              icon="shield"
              disabled={busy}
              onClick={() => {
                setPassword('');
                pendingExportPassword.current = '';
                void run(async () => {
                  await workspace.endBackupSession();
                  setSessionAuthorized(false);
                  onClose();
                });
              }}
            >
              Close and return to Device Only
            </UiButton>
          </div>
        </form>
      </div>

      <UiToastStatus message={status} tone="neutral" />

      <UiDialog
        open={sessionDialogOpen}
        onClose={() => setSessionDialogOpen(false)}
        title="Pause Device Only for backup session?"
        description="Temporarily pause Device Only for this explicitly authorized encrypted backup session? No account is required."
        footer={
          <>
            <UiButton variant="outline" onClick={() => setSessionDialogOpen(false)}>
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="lock"
              onClick={() => {
                setSessionDialogOpen(false);
                void run(async () => {
                  await workspace.beginBackupSession(true);
                  setSessionAuthorized(true);
                  setItems([]);
                  setHasLoaded(false);
                  setSelected([]);
                  setStatus('Backup session ready. Unlock Vault again if needed.');
                });
              }}
            >
              Pause Device Only
            </UiButton>
          </>
        }
      />

      <UiDialog
        open={exportDialogOpen}
        onClose={() => {
          pendingExportPassword.current = '';
          setExportDialogOpen(false);
        }}
        title="Export encrypted backup?"
        description="Export the selected exact records and deletion markers as an encrypted .vlbak backup? Keep this password and the backup safely."
        footer={
          <>
            <UiButton
              variant="outline"
              onClick={() => {
                pendingExportPassword.current = '';
                setExportDialogOpen(false);
              }}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              icon="lock"
              onClick={() => {
                const exportPassword = pendingExportPassword.current;
                pendingExportPassword.current = '';
                setExportDialogOpen(false);
                void run(async () => {
                  const selection = items
                    .filter(item => selected.includes(item.id))
                    .map(({ id, revision }) => ({ id, revision }));
                  if (selection.length !== selected.length) {
                    throw new Error('STALE_OPERATION');
                  }
                  await workspace.exportBackup(
                    tier,
                    selection,
                    exportPassword,
                    secrets,
                    history,
                    true,
                  );
                  setStatus('Encrypted .vlbak backup downloaded.');
                });
              }}
            >
              Confirm export
            </UiButton>
          </>
        }
      />
    </section>
  );
}
