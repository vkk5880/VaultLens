import { useId, useState } from 'react';
import type { ConflictChoice, ConflictPreview } from '../core/sync/conflict-review';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './ui-controls.css';
import './sync.css';

export interface SyncConflictReviewProps {
  preview: ConflictPreview;
  onChoose(choice: ConflictChoice | null): void;
}

interface PayloadSummary {
  readonly title: string | null;
  readonly snippet: string | null;
}

function summarizeConflictPayload(raw: string): PayloadSummary {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return { title: null, snippet: null };
    }
    const obj = parsed as Record<string, unknown>;
    const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : null;
    const fields =
      typeof obj.fields === 'object' && obj.fields !== null && !Array.isArray(obj.fields)
        ? (obj.fields as Record<string, unknown>)
        : null;
    const rawText = fields && typeof fields.text === 'string' ? fields.text.trim() : '';
    const snippet = rawText
      ? rawText.length > 180
        ? `${rawText.slice(0, 180)}…`
        : rawText
      : null;
    return { title, snippet };
  } catch {
    return { title: null, snippet: null };
  }
}

export function SyncConflictReview({
  preview,
  onChoose,
}: SyncConflictReviewProps) {
  const currentId = useId();
  const otherId = useId();
  const manualId = useId();

  const [trackedPreview, setTrackedPreview] = useState(preview);
  const [dismissed, setDismissed] = useState(false);
  const [manual, setManual] = useState(false);
  const [manualDraft, setManualDraft] = useState('');
  const [error, setError] = useState(false);

  if (trackedPreview !== preview) {
    setTrackedPreview(preview);
    setDismissed(false);
    setManual(false);
    setManualDraft('');
    setError(false);
  }

  const currentSummary = summarizeConflictPayload(preview.current);
  const otherSummary = summarizeConflictPayload(preview.other);

  function handleCancel() {
    setManual(false);
    setManualDraft('');
    setError(false);
    setDismissed(true);
    onChoose(null);
  }

  function handleToggleManual() {
    if (manual) {
      setManual(false);
      setManualDraft('');
      setError(false);
    } else {
      setManualDraft(preview.other);
      setError(false);
      setManual(true);
    }
  }

  return (
    <UiDialog
      open={!dismissed}
      size="wide"
      title="Review encrypted sync conflict"
      description="Choose the current server revision, the conflicting revision, or a manually edited payload. A new local revision is staged; nothing is automatically uploaded."
      closeLabel="Close conflict review"
      onClose={handleCancel}
      footer={
        <UiButton variant="ghost" onClick={handleCancel}>
          Cancel conflict review
        </UiButton>
      }
    >
      <div className="vl-sync-conflict-meta">
        <UiStatusPill
          label={`${preview.tier} tier conflict`}
          tone={preview.tier === 'VAULT' ? 'vault' : 'cloud'}
        />
        <UiStatusPill label="Local stage only · Zero auto-upload" tone="warning" />
      </div>

      <div className="vl-sync-conflict-grid">
        <div className="vl-field">
          <label htmlFor={currentId} className="vl-field__label">
            Current server payload
          </label>
          {currentSummary.title || currentSummary.snippet ? (
            <div className="vl-sync-conflict-summary">
              {currentSummary.title ? (
                <strong className="vl-sync-conflict-summary__title">
                  {currentSummary.title}
                </strong>
              ) : null}
              {currentSummary.snippet ? (
                <span className="vl-sync-conflict-summary__snippet">
                  {currentSummary.snippet}
                </span>
              ) : null}
            </div>
          ) : null}
          <textarea
            id={currentId}
            readOnly
            value={preview.current}
            rows={10}
            className="vl-field__control vl-textarea vl-sync-conflict-pane"
          />
        </div>

        <div className="vl-field">
          <label htmlFor={otherId} className="vl-field__label">
            Conflicting payload
          </label>
          {otherSummary.title || otherSummary.snippet ? (
            <div className="vl-sync-conflict-summary">
              {otherSummary.title ? (
                <strong className="vl-sync-conflict-summary__title">
                  {otherSummary.title}
                </strong>
              ) : null}
              {otherSummary.snippet ? (
                <span className="vl-sync-conflict-summary__snippet">
                  {otherSummary.snippet}
                </span>
              ) : null}
            </div>
          ) : null}
          <textarea
            id={otherId}
            readOnly
            value={preview.other}
            rows={10}
            className="vl-field__control vl-textarea vl-sync-conflict-pane"
          />
        </div>
      </div>

      <div className="vl-sync-conflict-actions">
        <UiButton
          variant="primary"
          onClick={() => {
            setManualDraft('');
            setError(false);
            onChoose({ kind: 'current' });
          }}
        >
          Use current server revision
        </UiButton>
        <UiButton
          variant="secondary"
          onClick={() => {
            setManualDraft('');
            setError(false);
            onChoose({ kind: 'other' });
          }}
        >
          Use conflicting revision
        </UiButton>
        <UiButton
          variant="outline"
          aria-expanded={manual}
          aria-pressed={manual}
          onClick={handleToggleManual}
        >
          Manual merge
        </UiButton>
      </div>

      {manual ? (
        <form
          className="vl-sync-form"
          onSubmit={event => {
            event.preventDefault();
            try {
              const parsed: unknown = JSON.parse(manualDraft);
              if (
                typeof parsed !== 'object' ||
                parsed === null ||
                Array.isArray(parsed)
              ) {
                setError(true);
                return;
              }
              setError(false);
              setManualDraft('');
              onChoose({ kind: 'manual', payload: parsed });
            } catch {
              setError(true);
            }
          }}
        >
          <div className="vl-sync-conflict-actions">
            <UiButton
              type="button"
              variant="ghost"
              onClick={() => {
                setManualDraft(preview.current);
                setError(false);
              }}
            >
              Load server payload
            </UiButton>
            <UiButton
              type="button"
              variant="ghost"
              onClick={() => {
                setManualDraft(preview.other);
                setError(false);
              }}
            >
              Load conflicting payload
            </UiButton>
          </div>

          <div className="vl-field">
            <label htmlFor={manualId} className="vl-field__label">
              Merged record payload (JSON)
            </label>
            <textarea
              id={manualId}
              name="payload"
              value={manualDraft}
              rows={12}
              required
              maxLength={262144}
              aria-invalid={error ? true : undefined}
              onChange={event => {
                setManualDraft(event.currentTarget.value);
                if (error) setError(false);
              }}
              className="vl-field__control vl-textarea vl-sync-conflict-editor"
            />
          </div>

          {error ? (
            <UiBanner
              tone="danger"
              message="Enter valid JSON matching the record payload."
            />
          ) : null}

          <div className="vl-sync-conflict-actions">
            <UiButton type="submit" variant="primary">
              Stage merged revision
            </UiButton>
          </div>
        </form>
      ) : null}
    </UiDialog>
  );
}
