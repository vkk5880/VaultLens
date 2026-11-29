import { CloudReview, decodedByteLength } from './CloudReview';
import type { FrozenPayload } from '../core/policy/payload';
import { readPayload } from '../core/policy/payload';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './ui-overlay.css';

export interface MediaReviewProps {
  readonly candidate: FrozenPayload;
  readonly id: string;
  readonly providerHandling: string;
  readonly durationMs?: number | undefined;
  readonly uses?: number | undefined;
  readonly maxBytes?: number | undefined;
  readonly onApprove: () => void;
  readonly onCancel: () => void;
  readonly onEdit?: (() => void) | undefined;
}

export function MediaReview({
  candidate,
  id,
  providerHandling,
  durationMs,
  uses,
  maxBytes,
  onApprove,
  onCancel,
  onEdit,
}: MediaReviewProps) {
  let payload: ReturnType<typeof readPayload> | null = null;
  try {
    payload = readPayload(candidate);
  } catch {
    payload = null;
  }
  if (!payload || !payload.attachments.length || payload.config.mode !== 'ONLY_IN_CLOUD') {
    return (
      <UiBanner
        tone="danger"
        icon="warning"
        title="Invalid media review"
        message="Public media disclosure requires at least one validated attachment and ONLY_IN_CLOUD mode."
        action={
          <UiButton variant="outline" onClick={onCancel}>
            Cancel
          </UiButton>
        }
      />
    );
  }

  return (
    <section
      aria-label="Public media disclosure"
      className="vl-consent-sheet"
    >
      <div className="vl-dialog vl-consent-sheet">
        <div className="vl-consent-sheet__header">
          <div className="vl-consent-sheet__title-group">
            <UiStatusPill
              tone="cloud"
              icon="document"
              label={`Public media disclosure · ${payload.attachments.length} file${payload.attachments.length === 1 ? '' : 's'}`}
            />
            <h2 className="vl-heading-card">Attached public media summary</h2>
          </div>
        </div>

        <UiBanner
          tone="info"
          icon="info"
          message="Only independently public or synthetic files shown below may be sent under ONLY_IN_CLOUD review."
        />

        <ul className="vl-consent-attachments">
          {payload.attachments.map((item, index) => (
            <li key={index} className="vl-consent-attachment">
              <div className="vl-consent-attachment__meta">
                <strong>{item.filename}</strong>
                <span className="vl-text-meta vl-tabular">
                  {item.mime} · {decodedByteLength(item.base64)} decoded bytes
                </span>
              </div>
            </li>
          ))}
        </ul>
      </div>

      <CloudReview
        candidate={candidate}
        reviewId={id}
        durationMs={durationMs ?? 120000}
        uses={uses ?? 1}
        maxBytes={maxBytes ?? candidate.bytes}
        providerHandling={providerHandling}
        onApprove={onApprove}
        onCancel={onCancel}
        onEdit={onEdit ?? onCancel}
      />
    </section>
  );
}
