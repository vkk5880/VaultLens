import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { OfflineDownloadProgress } from '../core/policy/server-models-and-privacy';
import { readShellStatus, readWaitingUpdateStatus } from '../sw/readiness';
import type { UpdateStatus } from '../sw/update-coordinator';
import { UiButton, type UiIconName } from './UiButton';
import { UiProgress } from './UiFeedback';
import { UiStatusPill, type UiStatusTone } from './UiStatus';
import { UpdateNotice } from './UpdateNotice';

export type OfflineShellState =
  | 'checking'
  | 'missing'
  | 'ready'
  | 'pending'
  | 'failed'
  | 'setup';

export interface OfflineSetupProps {
  workspace: LocalWorkspace;
  compact?: boolean | undefined;
  hideWhenReady?: boolean | undefined;
  onStateChange?: ((state: OfflineShellState) => void) | undefined;
  className?: string | undefined;
}

function shellPillConfig(state: OfflineShellState): {
  label: string;
  tone: UiStatusTone;
  pending: boolean;
  icon: UiIconName;
} {
  switch (state) {
    case 'ready':
      return { label: 'Static shell cached', tone: 'privacy', pending: false, icon: 'check' };
    case 'setup':
      return { label: 'Preparing files…', tone: 'warning', pending: true, icon: 'refresh' };
    case 'pending':
      return { label: 'Activation pending', tone: 'warning', pending: true, icon: 'refresh' };
    case 'failed':
      return { label: 'Setup failed', tone: 'danger', pending: false, icon: 'warning' };
    case 'checking':
      return { label: 'Checking shell…', tone: 'neutral', pending: true, icon: 'refresh' };
    case 'missing':
      return { label: 'Not prepared', tone: 'neutral', pending: false, icon: 'info' };
  }
}

function describeFailure(err: unknown, userCancelled: boolean): string {
  const base = 'Offline setup failed or was cancelled. Existing data is unchanged.';
  if (userCancelled) return base;
  const code = err instanceof Error ? err.message : '';
  const name = err instanceof Error ? err.name : '';
  if (code === 'INVALID_ASSET') {
    return `${base} Static build manifest is unavailable—use a production build (npm run build && npm run preview) instead of the dev server.`;
  }
  if (code === 'BUSY') {
    return `${base} Wait for active local indexing, Vault, or AI work to finish and try again.`;
  }
  if (code === 'INCOMPATIBLE_SCHEMA') {
    return `${base} Reload VaultLens to load the latest application version first.`;
  }
  if (name === 'TimeoutError' || code === 'CANCELLED') {
    return `${base} Download timed out—click Prepare offline application again to resume remaining files.`;
  }
  if (globalThis.isSecureContext === false || !navigator.serviceWorker) {
    return `${base} Open VaultLens over HTTPS or localhost to enable Service Worker caching.`;
  }
  return base;
}

function shellStatusMessage(state: OfflineShellState, failureDetail: string | null): string {
  switch (state) {
    case 'ready':
      return 'Static offline shell is cached. Local AI readiness is separate and not verified by shell caching.';
    case 'setup':
      return 'Preparing static files…';
    case 'pending':
      return 'Shell installation pending. Finish active work before closing or reopening VaultLens.';
    case 'failed':
      return failureDetail ?? 'Offline setup failed or was cancelled. Existing data is unchanged.';
    case 'checking':
      return 'Checking local shell…';
    case 'missing':
      return 'Static offline shell is not prepared. Local capture, notes, search, Vault, and spreadsheet math remain available in this session.';
  }
}

export function OfflineSetup({
  workspace,
  compact = false,
  hideWhenReady = false,
  onStateChange,
  className,
}: OfflineSetupProps) {
  const [state, setState] = useState<OfflineShellState>('checking');
  const [running, setRunning] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const [failureDetail, setFailureDetail] = useState<string | null>(null);
  const [progress, setProgress] = useState<OfflineDownloadProgress | null>(null);
  const active = useRef<AbortController | null>(null);
  const userCancelledRef = useRef(false);
  const checkedForUpdateRef = useRef(false);
  const recheckRef = useRef<(() => void) | null>(null);
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;

  useEffect(() => {
    onStateChangeRef.current?.(state);
  }, [state]);

  useEffect(() => {
    const controller = new AbortController();
    let checking = false;
    let needsFull = true;
    let previousPhase: string | undefined;
    let observedRegistration: ServiceWorkerRegistration | undefined;
    let observedWorker: ServiceWorker | undefined;
    let refreshQueued = false;

    const detachWorker = () => {
      if (observedWorker && typeof observedWorker.removeEventListener === 'function') {
        observedWorker.removeEventListener('statechange', onLifecycleChange);
      }
      observedWorker = undefined;
    };

    const detachRegistration = () => {
      detachWorker();
      if (observedRegistration && typeof observedRegistration.removeEventListener === 'function') {
        observedRegistration.removeEventListener('updatefound', onLifecycleChange);
      }
      observedRegistration = undefined;
    };

    const attachLifecycle = (reg: ServiceWorkerRegistration | undefined) => {
      if (reg !== observedRegistration) {
        detachRegistration();
        observedRegistration = reg;
        if (reg && typeof reg.addEventListener === 'function') {
          reg.addEventListener('updatefound', onLifecycleChange);
        }
      }
      const nextWorker = reg?.installing ?? reg?.waiting ?? undefined;
      if (nextWorker !== observedWorker) {
        detachWorker();
        observedWorker = nextWorker;
        if (nextWorker && typeof nextWorker.addEventListener === 'function') {
          nextWorker.addEventListener('statechange', onLifecycleChange);
        }
      }
    };

    const refresh = async (full: boolean) => {
      if (active.current) {
        needsFull = true;
        return;
      }
      if (checking || controller.signal.aborted) {
        if (full) refreshQueued = true;
        return;
      }
      checking = true;
      try {
        const reg = await navigator.serviceWorker?.getRegistration();
        if (controller.signal.aborted || active.current) return;
        attachLifecycle(reg);
        const phase = reg?.waiting
          ? 'waiting'
          : reg?.installing
            ? 'installing'
            : reg?.active
              ? 'active'
              : 'missing';
        const changed = previousPhase !== phase;
        previousPhase = phase;
        if (reg?.waiting) {
          needsFull = true;
          checkedForUpdateRef.current = false;
          setState('pending');
          const status = await readWaitingUpdateStatus(
            reg,
            await workspace.updateReport(),
            controller.signal,
          );
          if (!controller.signal.aborted && !active.current) setUpdate(status);
        } else {
          if (reg?.installing) {
            needsFull = true;
            setUpdate(null);
            setState('pending');
            return;
          }
          if (full || changed || needsFull) {
            const shell = await readShellStatus(controller.signal);
            if (!controller.signal.aborted && !active.current) {
              needsFull = false;
              const nextState = shell.ready ? 'ready' : reg?.active ? 'pending' : 'missing';
              setState(nextState);
              if (nextState === 'ready' && checkedForUpdateRef.current) {
                setUpdate('current');
              } else {
                setUpdate(null);
              }
            }
          }
        }
      } catch {
        if (!controller.signal.aborted && !active.current) {
          setUpdate('blocked-contexts');
          setState(s => (s === 'checking' ? 'missing' : s));
        }
      } finally {
        checking = false;
        if (refreshQueued && !controller.signal.aborted && !active.current) {
          refreshQueued = false;
          void refresh(true);
        }
      }
    };

    function onLifecycleChange() {
      void refresh(true);
    }

    const recheck = () => void refresh(true);
    recheckRef.current = recheck;
    recheck();
    navigator.serviceWorker?.addEventListener('controllerchange', recheck);
    window.addEventListener('pageshow', recheck);
    const timer = setInterval(() => void refresh(false), 4000);
    return () => {
      controller.abort();
      active.current?.abort();
      recheckRef.current = null;
      clearInterval(timer);
      detachRegistration();
      navigator.serviceWorker?.removeEventListener('controllerchange', recheck);
      window.removeEventListener('pageshow', recheck);
    };
  }, [workspace]);

  async function prepare() {
    if (active.current) {
      return;
    }
    const wasReady = state === 'ready';
    const controller = new AbortController();
    active.current = controller;
    userCancelledRef.current = false;
    checkedForUpdateRef.current = wasReady;
    setRunning(true);
    setUpdate(null);
    setFailureDetail(null);
    setProgress(null);
    setState('setup');
    try {
      const prepareFn = workspace.prepareOffline as (
        explicit: boolean,
        signal: AbortSignal,
        onProgress?: (info: OfflineDownloadProgress) => void,
      ) => Promise<void>;
      await prepareFn.call(workspace, true, controller.signal, info => setProgress(info));
      if (!controller.signal.aborted) {
        setState('pending');
        active.current = null;
        recheckRef.current?.();
      }
    } catch (err) {
      checkedForUpdateRef.current = false;
      setFailureDetail(describeFailure(err, userCancelledRef.current));
      setState('failed');
    } finally {
      active.current = null;
      setRunning(false);
    }
  }

  async function reloadToActivate() {
    if (reloading) return;
    setReloading(true);
    try {
      const ready = navigator.serviceWorker?.ready;
      if (ready) {
        await Promise.race([
          ready,
          new Promise<void>(resolve => {
            setTimeout(resolve, 5000);
          }),
        ]);
      }
    } catch {
      // Proceed to browser reload
    }
    window.location.reload();
  }

  if (hideWhenReady && state === 'ready') {
    return null;
  }

  const pill = shellPillConfig(state);
  const classes = ['vl-card', 'vl-section', className ?? ''].filter(Boolean).join(' ');

  return (
    <section
      aria-label="Offline application setup"
      className={classes}
      data-shell-state={state}
      data-compact={compact ? 'true' : undefined}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 'var(--space-2)',
        }}
      >
        <h3 className="vl-heading-card">Static offline application shell</h3>
        <UiStatusPill
          label={pill.label}
          tone={pill.tone}
          pending={pill.pending}
          icon={pill.icon}
        />
      </div>

      <p role="status">{shellStatusMessage(state, failureDetail)}</p>

      {state === 'setup' ? (
        <UiProgress
          value={
            progress && progress.total > 0
              ? Math.min(1, Math.max(0, progress.ratio))
              : undefined
          }
          label={
            progress && progress.total > 0
              ? `Downloading files: ${progress.staged}/${progress.total} (${Math.round(progress.ratio * 100)}%)`
              : 'Preparing application files…'
          }
          variant="bar"
        />
      ) : null}

      {(state === 'pending' || (state === 'ready' && update === 'current')) && update ? (
        <UpdateNotice status={update} />
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
        {state === 'pending' && update === null ? (
          <UiButton
            variant="primary"
            disabled={reloading}
            onClick={() => void reloadToActivate()}
          >
            {reloading ? 'Activating…' : 'Reload to activate offline mode'}
          </UiButton>
        ) : null}
        {state === 'missing' || state === 'failed' || state === 'ready' ? (
          <UiButton
            variant={state === 'ready' ? 'ghost' : 'secondary'}
            disabled={running}
            onClick={() => void prepare()}
          >
            {state === 'ready'
              ? 'Check and prepare offline update'
              : 'Prepare offline application'}
          </UiButton>
        ) : null}
        {running ? (
          <UiButton
            variant="outline"
            onClick={() => {
              userCancelledRef.current = true;
              active.current?.abort();
            }}
          >
            Cancel setup
          </UiButton>
        ) : null}
      </div>
    </section>
  );
}

export interface MandatoryStorageGateProps {
  workspace: LocalWorkspace | null;
  storageError: string | null;
}

/**
 * Blocks the workspace surface only while IndexedDB storage is still initializing
 * and local saving is not yet operational.
 */
export function MandatoryStorageGate({
  workspace,
  storageError,
}: MandatoryStorageGateProps) {
  if (workspace || storageError) {
    return null;
  }

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Initializing local storage"
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: '100%',
        padding: 'var(--space-6, 24px)',
      }}
    >
      <section className="vl-card vl-section" style={{ maxWidth: '420px', width: '100%' }}>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 'var(--space-2)',
          }}
        >
          <h2 className="vl-heading-card">Initializing local storage</h2>
          <UiStatusPill label="Starting" tone="warning" pending icon="refresh" />
        </div>
        <p className="vl-text-meta">
          Opening encrypted IndexedDB storage so notes, chats, and files can be saved locally.
        </p>
        <UiProgress label="Preparing local workspace storage…" variant="bar" />
      </section>
    </div>
  );
}
