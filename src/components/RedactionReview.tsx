import { useState } from 'react';
import { UiButton } from './UiButton';
import { UiTextarea } from './UiField';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './ui-overlay.css';

export interface RedactionReviewProps {
  readonly original: string;
  readonly question: string;
  readonly warning?: string | undefined;
  readonly onEdit: (value: string) => void;
  readonly onReview: () => void;
  readonly onCancel: () => void;
}

export function RedactionReview({
  original,
  question,
  warning,
  onEdit,
  onReview,
  onCancel,
}: RedactionReviewProps) {
  const [confirmedQuestion, setConfirmedQuestion] = useState<string | null>(
    null,
  );
  const confirmed = confirmedQuestion === question;
  const questionBytes = new TextEncoder().encode(question).length;
  const overLimit = questionBytes > 2048;
  const trimmedWarning = warning?.trim();

  return (
    <section
      aria-label="Public question review"
      className="vl-dialog vl-consent-sheet"
    >
      <header className="vl-consent-sheet__header">
        <div className="vl-consent-sheet__title-group">
          <UiStatusPill
            tone="cloud"
            icon="eye"
            label="Step 1 · Public rewrite inspection"
          />
          <h2 className="vl-heading-section">Review public question</h2>
        </div>
      </header>

      <UiBanner
        tone="warning"
        icon="warning"
        message="Review the independent public question. Removing identifiers alone does not anonymize private facts."
      />

      {trimmedWarning ? (
        <UiBanner tone="info" icon="info" message={trimmedWarning} />
      ) : null}

      <div className="vl-consent-panes">
        <div className="vl-consent-pane">
          <div className="vl-consent-pane__header vl-consent-pane__header--privacy">
            <UiStatusPill
              tone="privacy"
              icon="shield"
              label="Original private context (local only)"
            />
          </div>
          <details open className="vl-consent-details">
            <summary className="vl-consent-details__summary">
              Local context stays on this device
            </summary>
            <pre className="vl-consent-pre">{original}</pre>
          </details>
        </div>

        <div className="vl-consent-pane">
          <div className="vl-consent-pane__header vl-consent-pane__header--cloud">
            <UiStatusPill
              tone="cloud"
              icon="cloud"
              label="Proposed public question"
            />
          </div>
          <UiTextarea
            label="Public question"
            value={question}
            maxLength={2048}
            minRows={4}
            helperText={`${questionBytes} / 2048 UTF-8 bytes max (independent public text only)`}
            error={
              overLimit
                ? `Public question must be at most 2048 UTF-8 bytes (currently ${questionBytes}).`
                : undefined
            }
            onChange={event => {
              setConfirmedQuestion(null);
              onEdit(event.target.value);
            }}
          />
        </div>
      </div>

      <label className="vl-consent-attestation">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={event =>
            setConfirmedQuestion(event.target.checked ? question : null)
          }
        />
        <span>Only public, nonpersonal facts remain.</span>
      </label>

      <div className="vl-consent-actions">
        <UiButton
          variant="primary"
          icon="eye"
          disabled={!confirmed || !question.trim() || overLimit}
          onClick={() => {
            setConfirmedQuestion(null);
            onReview();
          }}
        >
          Continue to exact cloud review
        </UiButton>
        <UiButton
          variant="outline"
          onClick={() => {
            setConfirmedQuestion(null);
            onCancel();
          }}
        >
          Cancel
        </UiButton>
      </div>
    </section>
  );
}
