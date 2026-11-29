import { useRef, useState } from 'react';
import type { MutationPreview } from '../core/tools/mutation-review';
import { UiButton } from './UiButton';
import { UiBanner, UiToastStatus } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './chat.css';

export type MutationReviewProps = Readonly<{
  preview: MutationPreview;
  onConfirm: (id: string, digest: string) => Promise<void>;
  onCancel: () => void;
}>;

export function MutationReview(props: MutationReviewProps) {
  return (
    <MutationReviewBody
      key={`${props.preview.id}:${props.preview.digest}`}
      {...props}
    />
  );
}

function MutationReviewBody({
  preview,
  onConfirm,
  onCancel,
}: MutationReviewProps) {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const inflight = useRef(false);

  function handleConfirm() {
    if (inflight.current || busy) return;
    inflight.current = true;
    setBusy(true);
    setError('');
    setStatus('');
    void onConfirm(preview.id, preview.digest)
      .then(() => {
        setStatus('Change recorded.');
      })
      .catch(() => {
        setError('Change not confirmed. Check its receipt before retrying.');
      })
      .finally(() => {
        inflight.current = false;
        setBusy(false);
      });
  }

  const actionTone =
    preview.action === 'delete'
      ? 'danger'
      : preview.action === 'update'
        ? 'warning'
        : 'privacy';
  const actionIcon =
    preview.action === 'delete'
      ? 'trash'
      : preview.action === 'update'
        ? 'note'
        : 'plus';

  return (
    <section
      aria-label="Review proposed memory change"
      className="vl-dialog vl-mutation-review"
    >
      <header className="vl-mutation-review__header">
        <div className="vl-mutation-review__title-group">
          <h3 className="vl-heading-section">Review proposed memory change</h3>
          <div className="vl-mutation-review__badges">
            <UiStatusPill
              tone={actionTone}
              icon={actionIcon}
              label={preview.action}
            />
            <UiStatusPill tone="neutral" icon="shield" label={preview.tier} />
            <UiStatusPill
              tone={
                preview.classification === 'APPROVED_CLOUD'
                  ? 'cloud'
                  : 'privacy'
              }
              label={preview.classification}
            />
          </div>
        </div>
      </header>

      <div className="vl-mutation-diff">
        <div className="vl-mutation-pane vl-mutation-pane--before">
          <h4 className="vl-heading-card">Before</h4>
          {preview.before ? (
            <>
              <p className="vl-mutation-pane__title">{preview.before.title}</p>
              <pre className="vl-mutation-pane__pre">{preview.before.text}</pre>
            </>
          ) : (
            <p className="vl-mutation-pane__empty">
              No existing record (new memory item).
            </p>
          )}
        </div>

        <div
          className={
            preview.action === 'delete'
              ? 'vl-mutation-pane vl-mutation-pane--delete'
              : 'vl-mutation-pane vl-mutation-pane--after'
          }
        >
          <h4 className="vl-heading-card">After</h4>
          {preview.after ? (
            <>
              <p className="vl-mutation-pane__title">{preview.after.title}</p>
              <pre className="vl-mutation-pane__pre">{preview.after.text}</pre>
            </>
          ) : (
            <p className="vl-mutation-pane__empty">Record will be deleted.</p>
          )}
        </div>
      </div>

      {preview.action === 'delete' ? (
        <UiBanner
          tone="warning"
          icon="warning"
          message="Deleting this record also invalidates dependent knowledge and cached copies."
        />
      ) : null}

      {error ? (
        <UiBanner tone="danger" icon="warning" message={error} />
      ) : null}

      <div className="vl-mutation-review__actions">
        <UiButton
          variant={preview.action === 'delete' ? 'destructive' : 'primary'}
          icon={preview.action === 'delete' ? 'trash' : 'check'}
          disabled={busy}
          busy={busy}
          onClick={handleConfirm}
        >
          Confirm {preview.action}
        </UiButton>
        <UiButton
          variant="outline"
          disabled={busy}
          onClick={() => {
            if (!inflight.current && !busy) {
              onCancel();
            }
          }}
        >
          Cancel
        </UiButton>
      </div>

      <UiToastStatus message={status} tone="privacy" />
    </section>
  );
}
