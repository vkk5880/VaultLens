import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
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

function shellStatusMessage(state: OfflineShellState): string {
  switch (state) {
    case 'ready':
      return 'Static offline shell is cached. Local AI readiness is separate and not verified by shell caching.';
    case 'setup':
      return 'Preparing static files…';
    case 'pending':
      return 'Shell installation pending. Finish active work before closing or reopening VaultLens.';
    case 'failed':
      return 'Offline setup failed or was cancelled. Existing data is unchanged.';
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
  const [update, setUpdate] = useState<UpdateStatus | null>(null);
  const active = useRef<AbortController | null>(null);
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

    const refresh = async (full: boolean) => {
      if (active.current) {
        needsFull = true;
        return;
      }
      if (checking || controller.signal.aborted) return;
      checking = true;
      try {
        const reg = await navigator.serviceWorker?.getRegistration();
        if (controller.signal.aborted || active.current) return;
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
          setState('pending');
          const status = await readWaitingUpdateStatus(
            reg,
            await workspace.updateReport(),
            controller.signal,
          );
          if (!controller.signal.aborted && !active.current) setUpdate(status);
        } else {
          setUpdate(null);
          if (reg?.installing) {
            needsFull = true;
            setState('pending');
            return;
          }
          if (full || changed || needsFull) {
            const shell = await readShellStatus(controller.signal);
            if (!controller.signal.aborted && !active.current) {
              needsFull = false;
              setState(shell.ready ? 'ready' : reg?.active ? 'pending' : 'missing');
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
      }
    };

    const recheck = () => void refresh(true);
    recheck();
    navigator.serviceWorker?.addEventListener('controllerchange', recheck);
    window.addEventListener('pageshow', recheck);
    const timer = setInterval(() => void refresh(false), 4000);
    return () => {
      controller.abort();
      active.current?.abort();
      clearInterval(timer);
      navigator.serviceWorker?.removeEventListener('controllerchange', recheck);
      window.removeEventListener('pageshow', recheck);
    };
  }, [workspace]);

  async function prepare() {
    if (
      active.current ||
      !window.confirm(
        'Temporarily allow downloads of VaultLens static application files from this origin? No records or prompts are sent. Device Only is restored afterward.',
      )
    ) {
      return;
    }
    const controller = new AbortController();
    active.current = controller;
    setRunning(true);
    setUpdate(null);
    setState('setup');
    try {
      await workspace.prepareOffline(true, controller.signal);
      if (!controller.signal.aborted) setState('pending');
    } catch {
      setState('failed');
    } finally {
      active.current = null;
      setRunning(false);
    }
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

      <p role="status">{shellStatusMessage(state)}</p>

      {state === 'setup' ? (
        <UiProgress label="Preparing static application files" variant="bar" />
      ) : null}

      {state === 'pending' && update ? <UpdateNotice status={update} /> : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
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
          <UiButton variant="outline" onClick={() => active.current?.abort()}>
            Cancel setup
          </UiButton>
        ) : null}
      </div>
    </section>
  );
}
