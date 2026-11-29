import { useEffect, useState } from 'react';
import type { ReviewSession, ReviewState } from '../core/policy/review-session';
import { readPayload } from '../core/policy/payload';
import type { FrozenPayload } from '../core/policy/payload';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './ui-overlay.css';

export type CloudReviewProps = Readonly<{
  candidate: FrozenPayload;
  durationMs: number;
  uses: number;
  maxBytes: number;
  providerHandling: string;
  reviewId?: string | undefined;
  onApprove: () => void;
  onCancel: () => void;
  onEdit: () => void;
}>;

export function decodedByteLength(base64: string): number {
  try {
    return atob(base64).length;
  } catch {
    return Math.floor((base64.replace(/=+$/, '').length * 3) / 4);
  }
}

export function CloudReview(props: CloudReviewProps) {
  return <Review key={props.reviewId ?? props.candidate.serialized} {...props} />;
}

function Review({
  candidate,
  durationMs,
  uses,
  maxBytes,
  providerHandling,
  onApprove,
  onCancel,
  onEdit,
}: CloudReviewProps) {
  const [confirmed, setConfirmed] = useState(false);
  const payload = readPayload(candidate);
  const expirySeconds = Math.floor(durationMs / 1000);

  return (
    <section
      aria-label="Cloud request review"
      className="vl-dialog vl-consent-sheet"
    >
      <header className="vl-consent-sheet__header">
        <div className="vl-consent-sheet__title-group">
          <UiStatusPill
            tone="cloud"
            icon="eye"
            label="Step 2 · Exact cloud request inspection"
          />
          <h2 className="vl-heading-section">Review before sending</h2>
        </div>
      </header>

      <dl className="vl-consent-meta">
        <div className="vl-consent-meta__item">
          <dt>Destination</dt>
          <dd className="vl-consent-meta__mono">{payload.destination}</dd>
        </div>
        <div className="vl-consent-meta__item">
          <dt>Model</dt>
          <dd className="vl-consent-meta__mono">{payload.model}</dd>
        </div>
        <div className="vl-consent-meta__item">
          <dt>UTF-8 bytes</dt>
          <dd className="vl-tabular">
            {candidate.bytes} app-controlled UTF-8 bytes
          </dd>
        </div>
        <div className="vl-consent-meta__item">
          <dt>Max uses / cumulative bytes</dt>
          <dd className="vl-tabular">
            Up to {uses} sends · {maxBytes} cumulative bytes
          </dd>
        </div>
        <div className="vl-consent-meta__item">
          <dt>Expiry seconds</dt>
          <dd className="vl-tabular">
            Expires within {expirySeconds} seconds
          </dd>
        </div>
      </dl>

      <UiBanner
        tone="warning"
        icon="warning"
        title={providerHandling}
        message="Cloud providers may process or retain data separately. Grounding may generate provider queries. The preview describes app-controlled input, not SDK wire bytes."
      />

      <div className="vl-consent-summary-pills">
        <UiStatusPill
          tone="neutral"
          icon="chat"
          label={`history: ${payload.history.length}`}
        />
        <UiStatusPill
          tone="neutral"
          icon="info"
          label={`tools: ${payload.tools.length}`}
        />
        <UiStatusPill
          tone="neutral"
          icon="cloud"
          label={`urls: ${payload.urls.length}`}
        />
        <UiStatusPill
          tone="neutral"
          icon="document"
          label={`attachments: ${payload.attachments.length}`}
        />
      </div>

      <div className="vl-consent-payload">
        <h3 className="vl-heading-card">
          Exact text, history, tools, configuration and attachment bytes
        </h3>
        <pre className="vl-consent-pre">{candidate.serialized}</pre>
      </div>

      {payload.attachments.length > 0 ? (
        <ul className="vl-consent-attachments">
          {payload.attachments.map((item, index) => (
            <li key={index} className="vl-consent-attachment">
              <div className="vl-consent-attachment__meta">
                <strong>{item.filename}</strong>
                <span className="vl-text-meta vl-tabular">
                  {item.mime} · {decodedByteLength(item.base64)} decoded bytes ·{' '}
                  {item.base64.length} encoded characters
                </span>
              </div>
              {(item.mime === 'image/jpeg' || item.mime === 'image/png') && (
                <img
                  alt={'Reviewed attachment ' + (index + 1)}
                  src={'data:' + item.mime + ';base64,' + item.base64}
                  className="vl-consent-thumb"
                />
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <label className="vl-consent-attestation">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={event => setConfirmed(event.target.checked)}
        />
        <span>
          I confirm this is independently public or synthetic, nonpersonal and
          nonconfidential information.
        </span>
      </label>

      <div className="vl-consent-actions">
        <UiButton
          variant="primary"
          icon="check"
          disabled={!confirmed}
          onClick={() => {
            setConfirmed(false);
            onApprove();
          }}
        >
          Approve exact request
        </UiButton>
        <UiButton
          variant="outline"
          onClick={() => {
            setConfirmed(false);
            onEdit();
          }}
        >
          Edit
        </UiButton>
        <UiButton
          variant="outline"
          onClick={() => {
            setConfirmed(false);
            onCancel();
          }}
        >
          Cancel
        </UiButton>
      </div>
    </section>
  );
}

export interface CloudReviewSessionProps {
  session: ReviewSession;
  reviewId: string;
  providerHandling: string;
  onApproved: () => void;
  onEdit: () => void;
  onClosed: () => void;
}

/** Workspace consumes this local review state; approval never initiates a send by itself. */
export function CloudReviewSession({
  session,
  reviewId,
  providerHandling,
  onApproved,
  onEdit,
  onClosed,
}: CloudReviewSessionProps) {
  const [state, setState] = useState<ReviewState>(() => session.state());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const refresh = () => setState(session.state());
    refresh();
    const timer = setInterval(refresh, 250);
    return () => clearInterval(timer);
  }, [session, reviewId]);

  if (state.status === 'closed') {
    return (
      <p role="status" className="vl-consent-session-status">
        Review expired or was revoked. Prepare a new request.
      </p>
    );
  }
  if (state.status === 'approved') {
    return (
      <p role="status" className="vl-consent-session-status">
        Exact request approved. No automatic send.
      </p>
    );
  }
  if (state.id !== reviewId) {
    return (
      <p role="status" className="vl-consent-session-status">
        Request changed. Review the new request.
      </p>
    );
  }

  return (
    <div aria-busy={busy}>
      <CloudReview
        reviewId={state.id}
        candidate={state.candidate}
        durationMs={state.expiresInMs}
        uses={state.budget.uses}
        maxBytes={state.budget.bytes}
        providerHandling={providerHandling}
        onApprove={() => {
          if (busy) return;
          setBusy(true);
          void session
            .approve(reviewId, true)
            .then(ok => {
              setState(session.state());
              if (ok) onApproved();
            })
            .catch(() => {
              setState(session.state());
            })
            .finally(() => setBusy(false));
        }}
        onCancel={() => {
          session.close();
          setState(session.state());
          onClosed();
        }}
        onEdit={() => {
          session.close();
          setState(session.state());
          onEdit();
        }}
      />
    </div>
  );
}
