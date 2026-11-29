import { useEffect, useRef, useState, type RefObject } from 'react';
import type { ExecutionTrace } from '../core/ai/execution-trace';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiDrawer } from './UiOverlay';
import { UiStatusPill } from './UiStatus';

type RoutingStatus = Awaited<ReturnType<LocalWorkspace['routingStatus']>>;

export interface ExecutionInspectorProps {
  workspace: LocalWorkspace;
  id: string;
  revision: number;
  lockEpoch?: number | undefined;
  open?: boolean | undefined;
  onClose?: (() => void) | undefined;
  drawerMode?: 'docked' | 'overlay' | undefined;
  returnFocusRef?: RefObject<HTMLElement | null> | undefined;
  className?: string | undefined;
}

interface LoadedInspectorState {
  workspace: LocalWorkspace;
  id: string;
  revision: number;
  lockEpoch: number;
  trace: ExecutionTrace | null;
  config: RoutingStatus | null;
}

const INSPECTOR_DISCLAIMER =
  'Only metadata from the latest completed execution in this session is available. No inferred engine, raw prompts, hidden reasoning, or payloads are displayed.';

export function ExecutionInspector({
  workspace,
  id,
  revision,
  lockEpoch = 0,
  open,
  onClose,
  drawerMode = 'docked',
  returnFocusRef,
  className,
}: ExecutionInspectorProps) {
  const [loaded, setLoaded] = useState<LoadedInspectorState | null>(null);
  const prevTargetRef = useRef<{
    workspace: LocalWorkspace;
    id: string;
    revision: number;
    lockEpoch: number;
  } | null>(null);
  const dockedWrapRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const returnFocusPropRef = useRef(returnFocusRef);
  returnFocusPropRef.current = returnFocusRef;

  useEffect(() => {
    const prev = prevTargetRef.current;
    const lockChangedOnly =
      prev !== null &&
      prev.workspace === workspace &&
      prev.id === id &&
      prev.revision === revision &&
      prev.lockEpoch !== lockEpoch;

    prevTargetRef.current = { workspace, id, revision, lockEpoch };
    setLoaded(null);

    // When Vault locks mid-session without a new turn revision, keep trace cleared.
    if (lockChangedOnly) {
      return;
    }

    let current = true;
    const nextBase = { workspace, id, revision, lockEpoch };

    void workspace
      .executionTrace(id, revision)
      .then(t => {
        if (!current) return;
        setLoaded(existing => ({
          ...nextBase,
          trace: t,
          config:
            existing &&
            existing.workspace === workspace &&
            existing.id === id &&
            existing.revision === revision &&
            existing.lockEpoch === lockEpoch
              ? existing.config
              : null,
        }));
      })
      .catch(() => {});

    if (typeof workspace.routingStatus === 'function') {
      void workspace
        .routingStatus()
        .then(status => {
          if (!current) return;
          setLoaded(existing => ({
            ...nextBase,
            trace:
              existing &&
              existing.workspace === workspace &&
              existing.id === id &&
              existing.revision === revision &&
              existing.lockEpoch === lockEpoch
                ? existing.trace
                : null,
            config: status,
          }));
        })
        .catch(() => {
          if (!current) return;
          setLoaded(existing =>
            existing &&
            existing.workspace === workspace &&
            existing.id === id &&
            existing.revision === revision &&
            existing.lockEpoch === lockEpoch
              ? { ...existing, config: null }
              : existing,
          );
        });
    }

    return () => {
      current = false;
    };
  }, [workspace, id, revision, lockEpoch]);

  // Focus management and Escape dismissal for docked 340px studio drawer mode
  useEffect(() => {
    if (open !== true || drawerMode !== 'docked') return;

    const capturedTrigger =
      returnFocusPropRef.current?.current ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    const closeBtn = dockedWrapRef.current?.querySelector<HTMLButtonElement>(
      'button[aria-label="Close execution inspector"]',
    );
    closeBtn?.focus();

    function handleWindowKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.repeat) {
        event.preventDefault();
        onCloseRef.current?.();
      }
    }

    window.addEventListener('keydown', handleWindowKeyDown);
    return () => {
      window.removeEventListener('keydown', handleWindowKeyDown);
      const restoreTarget = returnFocusPropRef.current?.current ?? capturedTrigger;
      if (restoreTarget && restoreTarget.isConnected) {
        restoreTarget.focus();
      }
    };
  }, [open, drawerMode]);

  const isCurrentKey =
    loaded !== null &&
    loaded.workspace === workspace &&
    loaded.id === id &&
    loaded.revision === revision &&
    loaded.lockEpoch === lockEpoch;

  const trace = isCurrentKey ? loaded.trace : null;
  const config = isCurrentKey ? loaded.config : null;
  const observed = trace?.observed ?? 'UNKNOWN';

  const cardsContent = (
    <div className="vl-inspector-cards">
      {trace === null ? (
        <p className="vl-inspector-empty vl-text-meta">
          No AI turn has run in this chat during the current session yet. Run a local or
          reviewed cloud reply to inspect route and timing metadata.
        </p>
      ) : null}
      <section className="vl-card vl-inspector-card" aria-label="Route and engine">
        <h3 className="vl-heading-card vl-inspector-card__title">Route &amp; Engine</h3>
        <dl className="vl-inspector-dl">
          <div className="vl-inspector-row">
            <dt>Requested mode</dt>
            <dd>{trace?.requested ?? 'Not recorded'}</dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Effective mode</dt>
            <dd>{trace?.effective ?? 'Unknown'}</dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Observed inference source</dt>
            <dd>
              <UiStatusPill
                label={observed}
                tone={
                  observed === 'ON_DEVICE'
                    ? 'privacy'
                    : observed === 'IN_CLOUD'
                      ? 'cloud'
                      : 'neutral'
                }
                icon={
                  observed === 'ON_DEVICE'
                    ? 'shield'
                    : observed === 'IN_CLOUD'
                      ? 'cloud'
                      : 'info'
                }
              />
            </dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Route reason</dt>
            <dd>{trace?.routeReason ?? 'Not recorded'}</dd>
          </div>
          {trace?.steps?.length ? (
            <div className="vl-inspector-row">
              <dt>Execution steps</dt>
              <dd>
                <ol className="vl-inspector-steps">
                  {trace.steps.map((step, index) => (
                    <li key={`${index}:${step}`}>{step}</li>
                  ))}
                </ol>
              </dd>
            </div>
          ) : null}
        </dl>
      </section>

      <section className="vl-card vl-inspector-card" aria-label="Timing and budget">
        <h3 className="vl-heading-card vl-inspector-card__title">Timing &amp; Budget</h3>
        <dl className="vl-inspector-dl">
          <div className="vl-inspector-row">
            <dt>First-chunk latency</dt>
            <dd className="vl-tabular">
              {trace?.firstChunkMs == null ? 'Unavailable' : `${trace.firstChunkMs} ms`}
            </dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Measured inference time</dt>
            <dd className="vl-tabular">
              {trace?.elapsedMs == null ? 'Unavailable' : `${trace.elapsedMs} ms`}
            </dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Budget status</dt>
            <dd>{trace?.budgetStatus ?? 'Unknown'}</dd>
          </div>
        </dl>
      </section>

      <section className="vl-card vl-inspector-card" aria-label="Privacy and scope">
        <h3 className="vl-heading-card vl-inspector-card__title">Privacy &amp; Scope</h3>
        <dl className="vl-inspector-dl">
          <div className="vl-inspector-row">
            <dt>Redaction status</dt>
            <dd>{trace?.redactionStatus ?? 'Unknown'}</dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Outcome status</dt>
            <dd>{trace?.outcomeStatus ?? 'Unknown'}</dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Local synthesis</dt>
            <dd>{trace ? (trace.synthesis ? 'Yes' : 'No') : 'Unknown'}</dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Attachment refs</dt>
            <dd className="vl-inspector-mono">
              {trace?.attachmentRefs?.length ? trace.attachmentRefs.join(', ') : 'None'}
            </dd>
          </div>
          <div className="vl-inspector-row">
            <dt>Routing config</dt>
            <dd>
              {config
                ? `${config.source}${config.cloud ? ' (cloud eligible for review)' : ' (cloud disabled)'}`
                : 'Unavailable'}
            </dd>
          </div>
        </dl>
      </section>
    </div>
  );

  // Drawer presentation when `open` boolean is explicitly supplied
  if (open !== undefined) {
    if (!open) return null;

    const disclaimerNode = (
      <p className="vl-inspector-disclaimer vl-text-meta">{INSPECTOR_DISCLAIMER}</p>
    );

    if (drawerMode === 'docked') {
      return (
        <div
          ref={dockedWrapRef}
          id="vl-execution-inspector-drawer"
          className={['vl-inspector-drawer-wrap', className ?? ''].filter(Boolean).join(' ')}
        >
          <UiDrawer
            open={open}
            onClose={() => onClose?.()}
            mode="docked"
            width={340}
            title="Execution inspector"
            closeLabel="Close execution inspector"
            footer={disclaimerNode}
          >
            {cardsContent}
          </UiDrawer>
        </div>
      );
    }

    return (
      <UiDrawer
        open={open}
        onClose={() => onClose?.()}
        mode="overlay"
        width={340}
        title="Execution inspector"
        closeLabel="Close execution inspector"
        footer={disclaimerNode}
        className={className}
      >
        {cardsContent}
      </UiDrawer>
    );
  }

  // Standalone inline/collapsible rendering (preserves direct mount compatibility)
  const inlineClasses = ['vl-inspector-inline', className ?? ''].filter(Boolean).join(' ');
  return (
    <details aria-label="Execution inspector details" className={inlineClasses}>
      <summary className="vl-inspector-inline__summary">Execution inspector</summary>
      <div className="vl-inspector-inline__body">
        {cardsContent}
        <p className="vl-inspector-disclaimer vl-text-meta">{INSPECTOR_DISCLAIMER}</p>
      </div>
    </details>
  );
}
