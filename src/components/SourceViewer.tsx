import { useEffect, useRef, useState } from 'react';
import type { Source } from '../core/contracts/domain';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiButton, UiIcon } from './UiButton';
import { UiStatusPill } from './UiStatus';
import './knowledge.css';

export interface SourceViewerProps {
  workspace: LocalWorkspace;
  thread: string;
  revision: number;
  turn: string;
  reference: Source;
  label: string;
  lockEpoch?: number | undefined;
}

export function SourceViewer({
  workspace,
  thread,
  revision,
  turn,
  reference,
  label,
  lockEpoch = 0,
}: SourceViewerProps) {
  const controller = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const [value, setValue] =
    useState<Awaited<ReturnType<LocalWorkspace['resolveChatSource']>>>(null);
  const [state, setState] = useState<'closed' | 'loading' | 'ready' | 'unavailable'>('closed');

  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
      setValue(null);
      setState('closed');
    },
    [workspace, thread, revision, turn, reference.id, reference.revision, lockEpoch],
  );

  function close(restoreFocus = false) {
    controller.current?.abort();
    controller.current = null;
    setValue(null);
    setState('closed');
    if (restoreFocus) {
      trigger.current?.focus();
    }
  }

  async function open() {
    close();
    const lease = new AbortController();
    controller.current = lease;
    setState('loading');
    try {
      const result = await workspace.resolveChatSource(
        thread,
        revision,
        turn,
        reference,
        lease.signal,
      );
      if (!lease.signal.aborted) {
        setValue(result);
        setState(result ? 'ready' : 'unavailable');
      }
    } catch {
      if (!lease.signal.aborted) {
        setValue(null);
        setState('unavailable');
      }
    }
  }

  const expanded = state !== 'closed';

  return (
    <div className="vl-source-viewer">
      <button
        ref={trigger}
        type="button"
        className={expanded ? 'vl-chip vl-source-chip vl-selected' : 'vl-chip vl-source-chip'}
        aria-expanded={expanded}
        onClick={() => (state === 'closed' ? void open() : close(true))}
      >
        <UiIcon name="document" size={14} />
        <span className="vl-chip__label">{label}</span>
      </button>

      {state === 'loading' ? (
        <div role="status" className="vl-source-status">
          <UiStatusPill tone="neutral" pending label="Checking current source…" />
        </div>
      ) : null}

      {state === 'unavailable' ? (
        <div role="status" className="vl-source-status">
          <UiStatusPill tone="warning" icon="warning" label="Source unavailable or changed." />
        </div>
      ) : null}

      {state === 'ready' && value ? (
        <section
          aria-label="Authorized source"
          className="vl-card vl-source-card"
          onKeyDown={event => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              close(true);
            }
          }}
        >
          <div className="vl-source-card__header">
            <strong className="vl-source-card__title">{value.title}</strong>
            <div className="vl-source-card__meta">
              <UiStatusPill
                tone="neutral"
                icon="document"
                label={`Revision ${value.revision}`}
              />
              {value.page !== null ? (
                <UiStatusPill tone="neutral" icon="info" label={`page ${value.page}`} />
              ) : null}
              {value.partial ? (
                <UiStatusPill tone="warning" icon="warning" label="shortened excerpt" />
              ) : null}
            </div>
          </div>

          <p className="vl-source-card__excerpt">{value.text}</p>

          <div className="vl-source-card__actions">
            <UiButton variant="outline" icon="close" onClick={() => close(true)}>
              Close source
            </UiButton>
          </div>
        </section>
      ) : null}
    </div>
  );
}
