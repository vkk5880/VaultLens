import { useEffect, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { UiButton } from './UiButton';
import { UiBanner, UiToastStatus } from './UiFeedback';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './chat.css';

export function CloudDrafts({
  workspace,
  thread,
  revision,
  turns,
  disabled,
  defaultExpanded = true,
  onDeferred,
}: {
  workspace: LocalWorkspace;
  thread: string;
  revision: number;
  turns: readonly string[];
  disabled: boolean;
  defaultExpanded?: boolean | undefined;
  onDeferred?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [expanded, setExpanded] = useState(defaultExpanded);

  useEffect(() => {
    if (defaultExpanded) setExpanded(true);
  }, [defaultExpanded]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [hasSavedIntent, setHasSavedIntent] = useState(false);

  useEffect(() => {
    setConfirmOpen(false);
    setHasSavedIntent(false);
    setStatus('');
  }, [workspace, thread, revision]);

  useEffect(() => {
    if (disabled) {
      setConfirmOpen(false);
    }
  }, [disabled]);

  async function work(action: () => Promise<void>) {
    if (busy || disabled) return;
    setBusy(true);
    try {
      await action();
    } catch {
      setStatus('Review intent unavailable or changed.');
    } finally {
      setBusy(false);
    }
  }

  async function confirmDefer() {
    await work(async () => {
      await workspace.deferCloudReview(thread, revision, 'sanitize-cloud', turns.slice(-8));
      setConfirmOpen(false);
      setHasSavedIntent(true);
      onDeferred?.();
      setStatus('Review intent saved locally.');
    });
  }

  return (
    <section aria-label="Deferred cloud review" className="vl-card vl-draft-card">
      <div className="vl-draft-card__header">
        <UiStatusPill
          tone="neutral"
          icon="shield"
          label="Local reminder only — reconnection never auto-sends"
        />
        <UiButton
          variant="ghost"
          icon="chevron"
          iconSize={16}
          aria-expanded={expanded}
          onClick={() => setExpanded(prev => !prev)}
        >
          {expanded ? 'Hide' : 'Show'}
        </UiButton>
      </div>

      {expanded && (
        <div className="vl-draft-card__body">
          <div className="vl-draft-card__actions">
            <UiButton
              variant="outline"
              disabled={busy || disabled || !turns.length}
              onClick={() => setConfirmOpen(true)}
            >
              Defer public review
            </UiButton>
            <UiButton
              variant="ghost"
              disabled={busy || disabled}
              onClick={() =>
                void work(async () => {
                  const intent = await workspace.loadCloudReview(thread, revision);
                  setHasSavedIntent(Boolean(intent));
                  setStatus(
                    intent
                      ? 'Review intent exists. Write a new public question and open explicit review.'
                      : 'No deferred review.',
                  );
                })
              }
            >
              Inspect deferred review
            </UiButton>
            <UiButton
              variant="ghost"
              disabled={busy || disabled}
              onClick={() =>
                void work(async () => {
                  await workspace.clearCloudReview(thread, revision);
                  setHasSavedIntent(false);
                  setStatus('Deferred review removed.');
                })
              }
            >
              Discard deferred review
            </UiButton>
          </div>

          {hasSavedIntent && (
            <UiBanner
              tone="info"
              title="Saved local review reminder"
              message="Write a standalone public question in the composer and open explicit online review when ready."
            />
          )}

          <UiToastStatus message={status} />
        </div>
      )}

      <UiDialog
        open={confirmOpen}
        onClose={() => {
          if (!busy) setConfirmOpen(false);
        }}
        closeDisabled={busy}
        title="Save local review reminder"
        description="Save a separate local review intent referencing recent saved turns? Nothing leaves this device and reconnection never sends a request."
        footer={
          <>
            <UiButton variant="outline" disabled={busy} onClick={() => setConfirmOpen(false)}>
              Cancel
            </UiButton>
            <UiButton
              variant="primary"
              busy={busy}
              disabled={busy || disabled || !turns.length}
              onClick={() => void confirmDefer()}
            >
              Save local reminder
            </UiButton>
          </>
        }
      >
        <p className="vl-text-meta">
          Up to the {Math.min(turns.length, 8)} most recent saved turn references in this thread
          will be stored locally only.
        </p>
      </UiDialog>
    </section>
  );
}
