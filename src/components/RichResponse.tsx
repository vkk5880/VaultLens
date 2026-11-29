import { Component, Fragment, createElement } from 'react';
import type { ReactNode } from 'react';
import {
  MAX_INLINE_TABLE_ROWS,
  MAX_RESPONSE_BLOCKS,
  type BoundResponseBlock,
  type ObservedEngine,
  type ResponseBlockKind,
  type ResponseGrounding,
} from '../core/contracts/response-blocks';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { safeInline } from '../core/policy/safe-content';
import type { Turn } from '../core/storage/schema';
import { SafeMarkdown } from './SafeMarkdown';
import { UiButton, UiIcon, type UiIconName } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill, type UiStatusTone } from './UiStatus';
import './rich-response.css';

export type RichResponseOpenHandler = (
  turnId: string,
  blockId: string,
  triggerEl: HTMLElement,
) => void;

export interface RichBlockErrorBoundaryProps {
  resetKey: string;
  blockTitle: string;
  children: ReactNode;
}

interface RichBlockErrorBoundaryState {
  failed: boolean;
  failedKey: string;
}

export class RichBlockErrorBoundary extends Component<
  RichBlockErrorBoundaryProps,
  RichBlockErrorBoundaryState
> {
  override state: RichBlockErrorBoundaryState = {
    failed: false,
    failedKey: '',
  };

  static getDerivedStateFromError(): Partial<RichBlockErrorBoundaryState> {
    return { failed: true };
  }

  static getDerivedStateFromProps(
    props: RichBlockErrorBoundaryProps,
    state: RichBlockErrorBoundaryState,
  ): Partial<RichBlockErrorBoundaryState> | null {
    if (state.failed && state.failedKey !== props.resetKey) {
      return { failed: false, failedKey: props.resetKey };
    }
    if (!state.failed && state.failedKey !== props.resetKey) {
      return { failedKey: props.resetKey };
    }
    return null;
  }

  override render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="vl-card vl-rich-card vl-rich-card--fallback">
          <UiBanner
            tone="warning"
            title={this.props.blockTitle}
            message="Unable to display this interactive block. The complete text response above remains available."
          />
        </div>
      );
    }
    return this.props.children;
  }
}

export interface RichResponseProps {
  turn: Turn;
  displayText?: string | undefined;
  streaming?: boolean | undefined;
  workspace?: LocalWorkspace | undefined;
  threadId?: string | undefined;
  revision?: number | undefined;
  lockEpoch?: number | undefined;
  onOpenWorkspace?: RichResponseOpenHandler | undefined;
  renderBlockBody?: ((block: BoundResponseBlock) => ReactNode) | undefined;
}

const ALLOWED_BLOCK_KINDS: ReadonlySet<ResponseBlockKind> = new Set([
  'metric-strip',
  'chart',
  'table',
  'sheet',
  'diagram',
  'callout',
  'reference-preview',
]);

export function isExpandableResponseBlock(block: BoundResponseBlock): boolean {
  switch (block.kind) {
    case 'chart':
    case 'table':
    case 'sheet':
    case 'diagram':
    case 'reference-preview':
      return true;
    case 'metric-strip':
      return block.sources.length > 0 || block.meta !== undefined;
    case 'callout':
      return block.sources.length > 0 || block.variant === 'comparison';
  }
}

function blockCategoryIcon(kind: ResponseBlockKind): UiIconName {
  switch (kind) {
    case 'metric-strip':
    case 'chart':
      return 'chart';
    case 'table':
    case 'sheet':
      return 'table';
    case 'diagram':
      return 'expand';
    case 'callout':
      return 'note';
    case 'reference-preview':
      return 'document';
  }
}

function observedBadge(observed: ObservedEngine): {
  tone: UiStatusTone;
  icon: UiIconName;
  label: string;
} {
  switch (observed) {
    case 'ON_DEVICE':
      return { tone: 'privacy', icon: 'shield', label: 'ON_DEVICE' };
    case 'IN_CLOUD':
      return { tone: 'cloud', icon: 'cloud', label: 'IN_CLOUD' };
    case 'UNKNOWN':
      return { tone: 'neutral', icon: 'info', label: 'UNKNOWN' };
  }
}

function groundingBadge(grounding: ResponseGrounding): {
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

function renderSafeInline(text: string): ReactNode {
  return safeInline(text).map((part, idx) =>
    part.kind === 'text' ? (
      <Fragment key={idx}>{part.text}</Fragment>
    ) : (
      createElement(part.kind === 'emphasis' ? 'em' : part.kind, { key: idx }, part.text)
    ),
  );
}

function collectFooterUnitMeta(block: BoundResponseBlock): string {
  if (block.kind === 'chart') {
    const units = new Set<string>();
    for (const s of block.series) {
      if (s.currency) units.add(s.currency);
      else if (s.unit) units.add(s.unit);
    }
    return [...units].join(' · ');
  }
  if (block.kind === 'table' || block.kind === 'sheet') {
    const units = new Set<string>();
    for (const col of block.columns) {
      if (col.currency) units.add(col.currency);
      else if (col.unit) units.add(col.unit);
    }
    return [...units].join(' · ');
  }
  if (block.kind === 'metric-strip') {
    const units = new Set<string>();
    for (const item of block.items) {
      if (item.currency) units.add(item.currency);
      else if (item.unit) units.add(item.unit);
    }
    return [...units].join(' · ');
  }
  return '';
}

function renderCardFooter(block: BoundResponseBlock): ReactNode {
  const meta = 'meta' in block ? block.meta : undefined;
  const firstSource = block.kind === 'reference-preview' ? block.source : block.sources[0];
  const unitMeta = collectFooterUnitMeta(block);

  const parts: string[] = [];
  if (meta?.worksheet) {
    parts.push(meta.worksheet);
  } else if (block.kind === 'reference-preview') {
    parts.push(block.title);
  }
  if (meta) {
    parts.push(`rev ${meta.revision}`);
    parts.push(`${meta.filteredRows} matching rows`);
    parts.push(`${meta.groupCount} groups`);
  } else if (firstSource) {
    parts.push(`rev ${firstSource.revision}`);
    if (firstSource.page !== undefined) {
      parts.push(`page ${firstSource.page}`);
    }
    if (block.kind !== 'reference-preview' && block.sources.length > 1) {
      parts.push(`${block.sources.length} verified sources`);
    }
  } else {
    parts.push('No bound local source');
  }
  if (unitMeta) {
    parts.push(unitMeta);
  }

  return (
    <footer className="vl-rich-card__footer">
      <div className="vl-rich-card__footer-meta">
        <span className="vl-tabular">{parts.join(' · ')}</span>
      </div>
      {(meta?.truncated || meta?.partial || (block.kind === 'reference-preview' && block.truncatedExcerpt)) && (
        <div className="vl-rich-card__footer-flags">
          {meta?.truncated && <UiStatusPill tone="warning" icon="warning" label="Truncated result" />}
          {meta?.partial && <UiStatusPill tone="warning" icon="warning" label="Partial dataset" />}
          {block.kind === 'reference-preview' && block.truncatedExcerpt && (
            <UiStatusPill tone="warning" icon="warning" label="Shortened excerpt" />
          )}
        </div>
      )}
    </footer>
  );
}

function renderDefaultBlockBody(block: BoundResponseBlock): ReactNode {
  switch (block.kind) {
    case 'metric-strip':
      return (
        <div className="vl-rich-card__summary-list">
          {block.items.map((item, idx) => (
            <div key={idx} className="vl-tabular">
              <strong>{item.label}:</strong> {item.value ?? '—'}
              {item.currency ? ` ${item.currency}` : item.unit ? ` ${item.unit}` : ''}
            </div>
          ))}
        </div>
      );
    case 'chart':
      return (
        <div className="vl-rich-card__summary-list">
          {block.series.map((s, idx) => (
            <div key={idx}>
              <strong>{s.label}</strong> ({block.chartKind}, {s.points.length} points)
            </div>
          ))}
        </div>
      );
    case 'table':
      return (
        <div className="vl-markdown__table-wrap" style={{ overflowX: 'auto' }}>
          <table className="vl-markdown__table">
            <thead>
              <tr>
                {block.columns.map(col => (
                  <th key={col.id} scope="col">
                    {col.label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.previewRows.slice(0, MAX_INLINE_TABLE_ROWS).map((row, rIdx) => (
                <tr key={rIdx}>
                  {row.map((cell, cIdx) => (
                    <td key={cIdx} className="vl-tabular">
                      {cell === null ? '—' : String(cell)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'sheet':
      return (
        <p className="vl-text-meta vl-tabular">
          {block.sheetName ? `${block.sheetName} · ` : ''}
          Page {block.page} ({block.rows.length} of {block.totalRows} rows)
        </p>
      );
    case 'diagram':
      return (
        <pre className="vl-rich-card__pre">
          <code>{block.source}</code>
        </pre>
      );
    case 'callout':
      if (block.variant === 'comparison' && block.columns && block.rows) {
        return (
          <div className="vl-markdown__table-wrap" style={{ overflowX: 'auto' }}>
            <table className="vl-markdown__table">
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
        );
      }
      return (
        <ul className="vl-rich-card__summary-list">
          {(block.items ?? []).map((item, idx) => (
            <li key={idx}>{renderSafeInline(item)}</li>
          ))}
        </ul>
      );
    case 'reference-preview':
      return <p className="vl-rich-card__excerpt">{block.excerpt}</p>;
  }
}

interface RichBlockCardProps {
  turnId: string;
  block: BoundResponseBlock;
  onOpenWorkspace?: RichResponseOpenHandler | undefined;
  renderBlockBody?: ((block: BoundResponseBlock) => ReactNode) | undefined;
}

function RichBlockCard({
  turnId,
  block,
  onOpenWorkspace,
  renderBlockBody,
}: RichBlockCardProps) {
  const obs = observedBadge(block.observed);
  const ground = groundingBadge(block.grounding);
  const expandable = isExpandableResponseBlock(block);

  return (
    <section className="vl-card vl-rich-card" aria-label={block.title}>
      <header className="vl-rich-card__header">
        <div className="vl-rich-card__title-group">
          <UiIcon name={blockCategoryIcon(block.kind)} size={18} />
          <h4 className="vl-heading-card vl-rich-card__title">{block.title}</h4>
        </div>
        <div className="vl-rich-card__badges">
          <UiStatusPill tone={obs.tone} icon={obs.icon} label={obs.label} />
          <UiStatusPill tone={ground.tone} icon={ground.icon} label={ground.label} />
        </div>
        {expandable && (
          <div className="vl-rich-card__actions">
            <UiButton
              variant="outline"
              icon="expand"
              iconSize={16}
              disabled={!onOpenWorkspace}
              tooltip={
                onOpenWorkspace
                  ? undefined
                  : 'Artifact workspace unavailable in this view'
              }
              onClick={event => {
                onOpenWorkspace?.(turnId, block.blockId, event.currentTarget);
              }}
            >
              Open in Workspace
            </UiButton>
          </div>
        )}
      </header>
      <div className="vl-rich-card__body">
        {renderBlockBody ? renderBlockBody(block) : renderDefaultBlockBody(block)}
      </div>
      {renderCardFooter(block)}
    </section>
  );
}

export function RichResponse({
  turn,
  displayText,
  streaming = false,
  lockEpoch = 0,
  onOpenWorkspace,
  renderBlockBody,
}: RichResponseProps) {
  const narrativeText = displayText ?? turn.text;
  const isCommittedAssistant = turn.role === 'assistant' && turn.status === 'complete' && !streaming;
  const validBlocks = isCommittedAssistant
    ? (turn.blocks ?? [])
        .filter(block => ALLOWED_BLOCK_KINDS.has(block.kind))
        .slice(0, MAX_RESPONSE_BLOCKS)
    : [];

  const markdown = (
    <SafeMarkdown
      text={narrativeText}
      enhanced={turn.status === 'complete' && !streaming}
      streaming={streaming}
    />
  );

  if (validBlocks.length === 0) {
    return markdown;
  }

  return (
    <div className="vl-rich-response">
      {markdown}
      <div className="vl-rich-blocks" aria-label="Interactive response artifacts">
        {validBlocks.map(block => {
          const blockKey = `${turn.id}:${block.blockId}`;
          const resetKey = `${blockKey}:${lockEpoch}`;

          return (
            <RichBlockErrorBoundary key={blockKey} resetKey={resetKey} blockTitle={block.title}>
              <RichBlockCard
                turnId={turn.id}
                block={block}
                onOpenWorkspace={onOpenWorkspace}
                renderBlockBody={renderBlockBody}
              />
            </RichBlockErrorBoundary>
          );
        })}
      </div>
    </div>
  );
}
