import { useEffect, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiButton, UiIcon } from './UiButton';
import { UiStatusPill } from './UiStatus';

export interface VaultHudTarget {
  snapshot(): {
    configured?: boolean | undefined;
    unlocked: boolean;
    pending?: boolean | undefined;
  };
  lock(): Promise<void> | void;
  subscribe?(listener: () => void): () => void;
}

export interface InferenceStatusProps {
  workspace?: LocalWorkspace | null | undefined;
  compact?: boolean | undefined;
  vault?: VaultHudTarget | null | undefined;
  vaultUnlocked?: boolean | undefined;
  onLockVault?: (() => void | Promise<void>) | undefined;
  onOpenVault?: (() => void) | undefined;
  className?: string | undefined;
}

export interface InferenceSnapshot {
  strict: 'STRICT_READY' | 'STRICT_PENDING' | 'ONLINE_ALLOWED';
  device: string;
  online: boolean;
  connected: boolean;
}

export function readInferenceSnapshot(
  workspace?: LocalWorkspace | null,
): InferenceSnapshot {
  return {
    strict: workspace ? workspace.strictState : 'STRICT_PENDING',
    device: workspace ? (workspace.deviceReadiness ?? workspace.aiState) : 'unavailable',
    online: workspace ? Boolean(workspace.cloudAIAvailable) : false,
    connected: typeof navigator !== 'undefined' && navigator.onLine,
  };
}

export function InferenceStatus({
  workspace,
  compact = false,
  vault,
  vaultUnlocked,
  onLockVault,
  onOpenVault,
  className,
}: InferenceStatusProps) {
  const [, setTick] = useState(0);
  const [enforcing, setEnforcing] = useState(false);
  const [locking, setLocking] = useState(false);

  useEffect(() => {
    const sync = () => setTick(n => n + 1);
    const timer = window.setInterval(sync, 500);
    window.addEventListener('online', sync);
    window.addEventListener('offline', sync);
    const unsubVault = vault?.subscribe ? vault.subscribe(sync) : undefined;
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', sync);
      window.removeEventListener('offline', sync);
      unsubVault?.();
    };
  }, [workspace, vault]);

  const state = readInferenceSnapshot(workspace);
  const vaultSnap = vault ? vault.snapshot() : null;
  const isVaultUnlocked = vaultSnap
    ? Boolean(vaultSnap.unlocked && !vaultSnap.pending)
    : Boolean(vaultUnlocked);

  async function handleEnforceDeviceOnly() {
    if (!workspace || enforcing || state.strict === 'STRICT_READY') return;
    setEnforcing(true);
    try {
      await workspace.enforceDeviceOnly();
    } catch {
      // Host retains fail-closed STRICT_PENDING on incomplete teardown.
    } finally {
      setEnforcing(false);
      setTick(n => n + 1);
    }
  }

  async function handleLockVault() {
    if (locking || (!vault && !onLockVault)) return;
    setLocking(true);
    try {
      if (vault) {
        await vault.lock();
      }
      if (onLockVault) {
        await onLockVault();
      }
    } finally {
      setLocking(false);
      setTick(n => n + 1);
    }
  }

  if (compact) {
    const hudClasses = ['vl-privacy-hud', className ?? ''].filter(Boolean).join(' ');
    return (
      <div role="region" aria-label="Global privacy HUD" className={hudClasses}>
        <div className="vl-privacy-hud__cluster">
          {state.strict === 'STRICT_READY' ? (
            <UiStatusPill
              tone="privacy"
              icon="shield"
              label="Device Only active"
              className="vl-privacy-hud__pill"
            />
          ) : state.strict === 'ONLINE_ALLOWED' ? (
            <>
              <UiStatusPill
                tone="cloud"
                icon="eye"
                label="Online session permitted · Review required"
                className="vl-privacy-hud__pill"
              />
              {workspace ? (
                <UiButton
                  variant="outline"
                  icon="shield"
                  iconSize={16}
                  busy={enforcing}
                  disabled={enforcing}
                  className="vl-privacy-hud__action"
                  onClick={() => void handleEnforceDeviceOnly()}
                >
                  Return to Device Only
                </UiButton>
              ) : null}
            </>
          ) : (
            <UiStatusPill
              tone="warning"
              pending
              label="Verifying privacy…"
              className="vl-privacy-hud__pill"
            />
          )}
        </div>

        <div className="vl-privacy-hud__cluster">
          {isVaultUnlocked ? (
            <>
              <UiStatusPill
                tone="vault"
                icon="unlock"
                label="Vault unlocked"
                className="vl-privacy-hud__pill"
              />
              {vault || onLockVault ? (
                <UiButton
                  variant="outline"
                  icon="lock"
                  iconSize={16}
                  busy={locking}
                  disabled={locking}
                  className="vl-privacy-hud__action"
                  onClick={() => void handleLockVault()}
                >
                  Lock
                </UiButton>
              ) : null}
            </>
          ) : onOpenVault ? (
            <button
              type="button"
              className="vl-pill vl-pill--neutral vl-privacy-hud__vault-trigger"
              onClick={onOpenVault}
            >
              <UiIcon name="lock" size={14} />
              <span>Vault locked</span>
            </button>
          ) : (
            <UiStatusPill
              tone="neutral"
              icon="lock"
              label="Vault locked"
              className="vl-privacy-hud__pill"
            />
          )}
        </div>
      </div>
    );
  }

  const cardClasses = ['vl-card', 'vl-section', className ?? ''].filter(Boolean).join(' ');
  return (
    <section aria-label="Inference availability" className={cardClasses}>
      <p>
        Privacy:{' '}
        {state.strict === 'STRICT_READY'
          ? 'Device Only active (verified by host)'
          : state.strict === 'ONLINE_ALLOWED'
            ? 'Online session permitted · Review required'
            : 'Verifying privacy… (Device Only requested; cloud blocked)'}
      </p>
      <p>
        Device model: {state.device}. Connectivity:{' '}
        {state.connected ? 'browser reports connected' : 'offline (advisory only)'}. Cloud
        capability:{' '}
        {state.online ? 'verified release capability; review still required' : 'disabled'}. Web
        grounding / Live / Sync: disabled (P0 scope).
      </p>
    </section>
  );
}
