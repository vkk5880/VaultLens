import { useEffect, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiButton, UiIcon, type UiIconName } from './UiButton';
import { UiStatusPill, type UiStatusTone } from './UiStatus';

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

function deviceModelPillConfig(device: string): {
  label: string;
  tone: UiStatusTone;
  pending: boolean;
  icon: UiIconName;
} {
  if (device === 'ready') {
    return { label: 'Model ready', tone: 'privacy', pending: false, icon: 'check' };
  }
  if (device === 'downloading') {
    return { label: 'Preparing model…', tone: 'warning', pending: true, icon: 'refresh' };
  }
  if (device === 'downloadable') {
    return { label: 'Ready to download', tone: 'warning', pending: false, icon: 'info' };
  }
  if (device === 'error') {
    return { label: 'Preparation error', tone: 'danger', pending: false, icon: 'warning' };
  }
  if (device === 'unsupported') {
    return { label: 'Browser unsupported', tone: 'neutral', pending: false, icon: 'info' };
  }
  if (device === 'unavailable') {
    return { label: 'Not configured', tone: 'neutral', pending: false, icon: 'info' };
  }
  return { label: device, tone: 'neutral', pending: false, icon: 'info' };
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
    const timer = window.setInterval(sync, 250);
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

  const modelPill = deviceModelPillConfig(state.device);
  const cardClasses = [
    'vl-card',
    'vl-section',
    'vl-inference-card',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <section aria-label="Inference availability" className={cardClasses}>
      <h3 className="vl-heading-card">Privacy &amp; AI readiness</h3>
      <dl className="vl-inspector-dl vl-inference-card__grid">
        <div className="vl-inspector-row" data-capability-row="privacy">
          <dt>Privacy</dt>
          <dd>
            {state.strict === 'STRICT_READY' ? (
              <UiStatusPill
                tone="privacy"
                icon="shield"
                label="Device Only active"
              />
            ) : state.strict === 'ONLINE_ALLOWED' ? (
              <UiStatusPill
                tone="cloud"
                icon="eye"
                label="Online session permitted · Review required"
              />
            ) : (
              <UiStatusPill
                tone="warning"
                pending
                label="Verifying privacy…"
              />
            )}
          </dd>
        </div>

        <div className="vl-inspector-row" data-capability-row="model">
          <dt>On-device model</dt>
          <dd>
            <UiStatusPill
              label={modelPill.label}
              tone={modelPill.tone}
              pending={modelPill.pending}
              icon={modelPill.icon}
            />
          </dd>
        </div>

        <div className="vl-inspector-row" data-capability-row="connectivity">
          <dt>Browser connectivity</dt>
          <dd className="vl-inference-card__detail">
            <UiStatusPill
              label={state.connected ? 'Connected (advisory)' : 'Offline (advisory)'}
              tone="neutral"
              icon="info"
            />
            <span className="vl-text-meta">
              Browser network state only — offline status does not verify on-device model readiness.
            </span>
          </dd>
        </div>

        <div className="vl-inspector-row" data-capability-row="cloud">
          <dt>Cloud capability</dt>
          <dd className="vl-inference-card__detail">
            <UiStatusPill
              label={state.online ? 'Eligible for review' : 'Disabled'}
              tone={state.online ? 'cloud' : 'neutral'}
              icon={state.online ? 'cloud' : 'lock'}
            />
            <span className="vl-text-meta">
              Explicit payload review is required per request; free provider quota is never assumed.
            </span>
          </dd>
        </div>
      </dl>
    </section>
  );
}
