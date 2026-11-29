import { CloudReview } from './CloudReview';
import type { FrozenPayload } from '../core/policy/payload';
import { readPayload } from '../core/policy/payload';
import {
  aggregatePayloadShape,
  proposalSchema,
  publicValueSchema,
} from '../core/tools/cloud-aggregate';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import './ui-overlay.css';

export interface AggregateReviewProps {
  readonly candidate: FrozenPayload;
  readonly id: string;
  readonly providerHandling: string;
  readonly onApprove: () => void;
  readonly onCancel: () => void;
}

export function AggregateReview({
  candidate,
  id,
  providerHandling,
  onApprove,
  onCancel,
}: AggregateReviewProps) {
  let payload: ReturnType<typeof readPayload> | null = null;
  try {
    payload = readPayload(candidate);
  } catch {
    payload = null;
  }
  if (!payload || !aggregatePayloadShape(payload)) {
    return (
      <UiBanner
        tone="danger"
        icon="warning"
        title="Invalid aggregate review"
        message="Public aggregate payload failed structural verification. No approval is permitted."
        action={
          <UiButton variant="outline" onClick={onCancel}>
            Cancel
          </UiButton>
        }
      />
    );
  }

  const firstResult = payload.toolResults[0];
  const isResultPhase = Boolean(firstResult);
  const parsedProposal = firstResult
    ? proposalSchema.safeParse(firstResult.arguments)
    : null;
  const parsedValue = firstResult
    ? publicValueSchema.safeParse(firstResult.result)
    : null;

  return (
    <section
      aria-label="Public aggregate disclosure"
      className="vl-consent-sheet"
    >
      <div className="vl-dialog vl-consent-sheet">
        <div className="vl-consent-sheet__header">
          <div className="vl-consent-sheet__title-group">
            <UiStatusPill
              tone={isResultPhase ? 'warning' : 'cloud'}
              icon={isResultPhase ? 'warning' : 'eye'}
              label={
                isResultPhase
                  ? 'Phase 2 (Result) · Consumes durable disclosure allowance'
                  : 'Phase 1 (Proposal) · Public alias and question only'
              }
            />
            <h2 className="vl-heading-card">
              {isResultPhase
                ? 'Phase 2 (Result) — Exact scalar aggregate disclosure'
                : 'Phase 1 (Proposal) — Public column alias and question'}
            </h2>
          </div>
        </div>

        <UiBanner
          tone={isResultPhase ? 'warning' : 'info'}
          icon={isResultPhase ? 'warning' : 'info'}
          message={
            isResultPhase
              ? 'Review the exact aggregate result separately. This disclosure consumes the durable disclosure allowance; raw rows and contributor IDs never leave this device.'
              : 'Review public column aliases and question only. Zero rows, contributor IDs, or local source titles leave this device.'
          }
        />

        {isResultPhase && parsedProposal?.success && parsedValue?.success ? (
          <dl className="vl-consent-meta">
            <div className="vl-consent-meta__item">
              <dt>Public column alias</dt>
              <dd className="vl-consent-meta__mono">
                {parsedProposal.data.column}
              </dd>
            </div>
            <div className="vl-consent-meta__item">
              <dt>Operation</dt>
              <dd>{parsedValue.data.operation}</dd>
            </div>
            <div className="vl-consent-meta__item">
              <dt>Exact scalar value</dt>
              <dd className="vl-tabular">
                {parsedValue.data.value}
                {parsedValue.data.currency
                  ? ` ${parsedValue.data.currency}`
                  : ''}
                {parsedValue.data.unit ? ` ${parsedValue.data.unit}` : ''}
              </dd>
            </div>
          </dl>
        ) : null}
      </div>

      <CloudReview
        candidate={candidate}
        reviewId={id}
        durationMs={120000}
        uses={1}
        maxBytes={candidate.bytes}
        providerHandling={providerHandling}
        onApprove={onApprove}
        onCancel={onCancel}
        onEdit={onCancel}
      />
    </section>
  );
}
