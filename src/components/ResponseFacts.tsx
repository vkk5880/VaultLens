import { Fragment, createElement } from 'react';
import type { ReactNode } from 'react';
import { matchesSource, type Source } from '../core/contracts/domain';
import type {
  BoundResponseBlock,
  ResponseGrounding,
} from '../core/contracts/response-blocks';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { safeInline } from '../core/policy/safe-content';
import type { UiIconName } from './UiButton';
import { SourceViewer } from './SourceViewer';
import { UiStatusPill, type UiStatusTone } from './UiStatus';
import './rich-response.css';

export type ResponseFactBlock = Extract<
  BoundResponseBlock,
  { kind: 'metric-strip' | 'callout' }
>;

export interface ResponseFactsProps {
  block: ResponseFactBlock;
  workspace?: LocalWorkspace | undefined;
  threadId?: string | undefined;
  revision?: number | undefined;
  turnId?: string | undefined;
  turnEvidence?: readonly Source[] | undefined;
  lockEpoch?: number | undefined;
}

function renderSafeInline(text: string): ReactNode {
  return safeInline(text).map((part, idx) =>
    part.kind === 'text' ? (
      <Fragment key={idx}>{part.text}</Fragment>
    ) : (
      createElement(part.kind === 'emphasis' ? 'em' : part.kind, { key: idx }, part.text)
    ),
  );
}

function groundingMeta(grounding: ResponseGrounding): {
  tone: UiStatusTone;
  icon: UiIconName;
  label: string;
} {
  switch (grounding) {
    case 'exact-computed':
      return { tone: 'privacy', icon: 'check', label: 'Exact Computed' };
    case 'cited-source':
      return { tone: 'neutral', icon: 'document', label: 'Cited Source' };
    case 'illustrative':
      return { tone: 'warning', icon: 'warning', label: 'Illustrative' };
  }
}

function filterVerifiedSources(
  blockSources: readonly Source[],
  turnEvidence?: readonly Source[],
  requireEvidence = false,
): Source[] {
  if (!turnEvidence) return requireEvidence ? [] : [...blockSources];
  return blockSources.filter(ref => turnEvidence.some(ev => matchesSource(ref, ev)));
}

function sourceReactKey(src: Source, idx: number, lockEpoch = 0): string {
  const pagePart = src.page ?? 'na';
  const offsetPart = src.offsets ? `${src.offsets.start}-${src.offsets.end}` : 'all';
  return `${src.id}:${src.revision}:${pagePart}:${offsetPart}:${idx}:${lockEpoch}`;
}

function FactsSourceCards({
  sources,
  workspace,
  threadId,
  revision,
  turnId,
  lockEpoch = 0,
}: {
  sources: readonly Source[];
  workspace?: LocalWorkspace | undefined;
  threadId?: string | undefined;
  revision?: number | undefined;
  turnId?: string | undefined;
  lockEpoch?: number | undefined;
}) {
  if (sources.length === 0) return null;

  return (
    <div className="vl-facts-sources" aria-label="Linked citations">
      {sources.map((src, idx) =>
        workspace && threadId && revision !== undefined && turnId ? (
          <SourceViewer
            key={sourceReactKey(src, idx, lockEpoch)}
            workspace={workspace}
            thread={threadId}
            revision={revision}
            turn={turnId}
            reference={src}
            label={`Source ${idx + 1}`}
            lockEpoch={lockEpoch}
          />
        ) : (
          <UiStatusPill
            key={sourceReactKey(src, idx)}
            tone="neutral"
            icon="document"
            label={`Source ${idx + 1} · rev ${src.revision}${src.page !== undefined ? ` · p.${src.page}` : ''}`}
          />
        ),
      )}
    </div>
  );
}

export function ResponseFacts({
  block,
  workspace,
  threadId,
  revision,
  turnId,
  turnEvidence,
  lockEpoch = 0,
}: ResponseFactsProps) {
  const verifiedSources = filterVerifiedSources(
    block.sources,
    turnEvidence,
    Boolean(workspace && threadId && revision !== undefined && turnId),
  );
  const grounding = groundingMeta(block.grounding);

  if (block.kind === 'metric-strip') {
    return (
      <div className="vl-facts">
        <div
          className="vl-metric-strip"
          data-columns={Math.min(4, Math.max(1, block.items.length))}
        >
          {block.items.map((item, idx) => {
            const unitOrCurrency = item.currency ?? item.unit;
            const captionParts: string[] = [];
            if (item.caption) captionParts.push(item.caption);
            if (item.denominator !== undefined && item.denominator !== '0') {
              captionParts.push(`n = ${item.denominator}`);
            }
            if (item.rounded) {
              captionParts.push('Rounded');
            }
            return (
              <div key={idx} className="vl-metric-tile">
                <div className="vl-metric-tile__top">
                  <span className="vl-metric-tile__label">{item.label}</span>
                  <UiStatusPill
                    tone={grounding.tone}
                    icon={grounding.icon}
                    label={grounding.label}
                    className="vl-metric-tile__pill"
                  />
                </div>
                <div className="vl-metric-tile__value-row">
                  <span className="vl-metric-tile__value vl-tabular">
                    {item.value === null ? '—' : item.value}
                  </span>
                  {unitOrCurrency ? (
                    <span className="vl-metric-tile__unit">{unitOrCurrency}</span>
                  ) : null}
                </div>
                {captionParts.length > 0 && (
                  <p className="vl-metric-tile__caption vl-tabular">
                    {captionParts.join(' · ')}
                  </p>
                )}
              </div>
            );
          })}
        </div>

        <FactsSourceCards
          sources={verifiedSources}
          workspace={workspace}
          threadId={threadId}
          revision={revision}
          turnId={turnId}
          lockEpoch={lockEpoch}
        />
      </div>
    );
  }

  return (
    <div
      className={
        block.variant === 'comparison'
          ? 'vl-facts vl-callout vl-callout--comparison'
          : 'vl-facts vl-callout vl-callout--summary'
      }
    >
      <div className="vl-callout__meta">
        <UiStatusPill tone={grounding.tone} icon={grounding.icon} label={grounding.label} />
      </div>

      {block.variant === 'comparison' && block.columns && block.rows ? (
        <div className="vl-callout__table-wrap" style={{ overflowX: 'auto' }}>
          <table className="vl-callout__table">
            <thead>
              <tr>
                {block.columns.map((col, idx) => (
                  <th key={idx} scope="col">
                    {renderSafeInline(col)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx}>{renderSafeInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <ul className="vl-callout__list">
          {(block.items ?? []).map((item, idx) => (
            <li key={idx} className="vl-callout__item">
              {renderSafeInline(item)}
            </li>
          ))}
        </ul>
      )}

      <FactsSourceCards
        sources={verifiedSources}
        workspace={workspace}
        threadId={threadId}
        revision={revision}
        turnId={turnId}
        lockEpoch={lockEpoch}
      />
    </div>
  );
}
