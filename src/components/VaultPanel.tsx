import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { VaultWorkspace } from '../core/knowledge/vault-workspace';
import { UiBanner, UiProgress } from './UiFeedback';
import { VaultDrawer } from './VaultDrawer';
import type { VaultLockNotice } from './VaultDrawer';
import { VaultRecords, type VaultAskTarget } from './VaultRecords';
import './vault.css';

export type { VaultAskTarget };

export interface VaultPanelProps {
  workspace: LocalWorkspace;
  onChanged?: (() => Promise<void>) | undefined;
  onLock?: (() => void) | undefined;
  onAskLocalAI?: ((target: VaultAskTarget) => void) | undefined;
  onAskCloudAI?: ((target: VaultAskTarget) => void) | undefined;
}

export function VaultPanel({
  workspace,
  onChanged,
  onLock,
  onAskLocalAI,
  onAskCloudAI,
}: VaultPanelProps) {
  const [vault, setVault] = useState<VaultWorkspace | null>(null);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let active = true;
    setVault(null);
    setUnavailable(false);
    void workspace
      .openVault()
      .then(instance => {
        if (active) setVault(instance);
      })
      .catch(() => {
        if (active) setUnavailable(true);
      });
    return () => {
      active = false;
    };
  }, [workspace]);

  if (!vault) {
    return (
      <section aria-label="Vault" className="vl-vault-root">
        <h2 className="vl-heading-page">Vault</h2>
        {unavailable ? (
          <UiBanner
            tone="danger"
            title="Secure Vault unavailable."
            message="Local encrypted Vault storage could not be opened on this device."
          />
        ) : (
          <div className="vl-card vl-vault-opening">
            <UiProgress variant="spinner" label="Opening Vault…" />
          </div>
        )}
      </section>
    );
  }

  return (
    <ConnectedVault
      vault={vault}
      workspace={workspace}
      onChanged={onChanged}
      onLock={onLock}
      onAskLocalAI={onAskLocalAI}
      onAskCloudAI={onAskCloudAI}
    />
  );
}

function ConnectedVault({
  vault,
  workspace,
  onChanged,
  onLock,
  onAskLocalAI,
  onAskCloudAI,
}: {
  vault: VaultWorkspace;
  workspace: LocalWorkspace;
  onChanged?: (() => Promise<void>) | undefined;
  onLock?: (() => void) | undefined;
  onAskLocalAI?: ((target: VaultAskTarget) => void) | undefined;
  onAskCloudAI?: ((target: VaultAskTarget) => void) | undefined;
}) {
  const view = useSyncExternalStore(vault.subscribe, vault.snapshot, vault.snapshot);
  const subscribeSync =
    typeof workspace.syncSubscribe === 'function' ? workspace.syncSubscribe : () => () => {};
  const getVaultSyncReady = () =>
    workspace.syncSelected === undefined && workspace.syncTiers === undefined
      ? Boolean(workspace.syncEnabled)
      : Boolean(workspace.syncEnabled && workspace.syncSelected && workspace.syncTiers?.vault);
  const vaultSyncEnabled = useSyncExternalStore(
    subscribeSync,
    getVaultSyncReady,
    getVaultSyncReady,
  );
  const [transition, setTransition] = useState('');
  const [lockNotice, setLockNotice] = useState<VaultLockNotice | null>(null);
  const onLockRef = useRef(onLock);
  onLockRef.current = onLock;

  useEffect(() => {
    if (!view.unlocked || view.pending) {
      setTransition('');
    } else {
      setLockNotice(null);
    }
    if (!view.unlocked) {
      onLockRef.current?.();
    }
  }, [view.generation, view.unlocked, view.pending]);

  const showUnlocked = view.unlocked && !view.pending;

  return (
    <VaultDrawer
      configured={view.configured}
      unlocked={view.unlocked}
      pending={view.pending}
      storageReady={true}
      lockNotice={lockNotice}
      onClearLockNotice={() => setLockNotice(null)}
      onUnlock={(password, setup) => vault.unlock(password, setup)}
      onLock={() => vault.lock()}
    >
      {showUnlocked ? (
        <>
          <VaultRecords
            key={view.generation}
            vault={vault}
            moveEnabled={workspace.vaultMovesEnabled}
            syncEnabled={vaultSyncEnabled}
            onAskLocalAI={onAskLocalAI}
            onAskCloudAI={onAskCloudAI}
            onStatus={message => setTransition(message)}
            onPasswordOutcome={outcome => {
              if (outcome === 'success') {
                setTransition('');
                setLockNotice({
                  tone: 'info',
                  message:
                    'Vault passphrase updated and Vault locked. Unlock with your new passphrase.',
                });
              } else if (!vault.snapshot().unlocked) {
                setTransition('');
                setLockNotice({
                  tone: 'danger',
                  message:
                    'Current passphrase was incorrect. Your Vault passphrase was not changed.',
                });
              }
            }}
            onSync={async (id, rev) => {
              await workspace.stageVaultSync(id, rev, true);
            }}
            onReverse={async (id, rev) => {
              const result = await workspace.moveToNormal(id, rev, true);
              await onChanged?.();
              setTransition(
                result.cleanup === 'cleaned'
                  ? 'Moved to Normal storage; cleanup complete.'
                  : 'Move committed; cleanup remains pending.',
              );
            }}
            onResume={async () => {
              const result = await workspace.resumeVaultMoves();
              await onChanged?.();
              setTransition(
                result.remaining
                  ? `${result.remaining} Vault transitions remain pending.`
                  : 'No pending Vault transitions.',
              );
            }}
          />
          <div
            role="status"
            aria-live="polite"
            className={
              transition ? 'vl-vault-status' : 'vl-vault-status vl-vault-status--empty'
            }
          >
            {transition}
          </div>
        </>
      ) : null}
    </VaultDrawer>
  );
}
