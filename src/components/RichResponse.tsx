import { Component, Suspense, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import {
  MAX_RESPONSE_BLOCKS,
  type BoundResponseBlock,
  type ObservedEngine,
  type ResponseBlockKind,
  type ResponseColumn,
  type ResponseGrounding,
} from '../core/contracts/response-blocks';
import type { Source } from '../core/contracts/domain';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { Turn } from '../core/storage/schema';
import { AnalyticsChart } from './AnalyticsChart';
import { ResponseDiagram } from './ResponseDiagram';
import { ResponseFacts } from './ResponseFacts';
import { ResponsePreview } from './ResponsePreview';
import { ResponseTable, type ResponseTableCell } from './ResponseTable';
import { SafeMarkdown } from './SafeMarkdown';
import { UiButton, UiIcon, type UiIconName } from './UiButton';
import { UiBanner, UiSkeleton } from './UiFeedback';
import { UiStatusPill, UiTabs, type UiStatusTone } from './UiStatus';
import './rich-response.css';
import './response-artifacts.css';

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

interface RichBlockBodyContext {
  turnId: string;
  turnEvidence: readonly Source[];
  workspace?: LocalWorkspace | undefined;
  threadId?: string | undefined;
  revision?: number | undefined;
  lockEpoch: number;
  onOpenWorkspace?: RichResponseOpenHandler | undefined;
}

const CHART_VIEW_TABS = [
  { id: 'chart', label: 'Chart' },
  { id: 'table', label: 'Table' },
] as const;

interface RichChartBlockProps {
  block: Extract<BoundResponseBlock, { kind: 'chart' }>;
  onExpand?: ((triggerEl: HTMLElement) => void) | undefined;
}

function RichChartBlock({ block, onExpand }: RichChartBlockProps) {
  const [viewMode, setViewMode] = useState<'chart' | 'table'>('chart');

  useEffect(() => {
    setViewMode('chart');
  }, [block.blockId]);

  const { columns, rows, totalRows } = useMemo(() => {
    const pointLen = block.series[0]?.points.length ?? 0;
    const categoryCol: ResponseColumn = {
      id: 'category',
      label: 'Category',
      type: 'string',
      scale: 0,
      unit: null,
      currency: null,
    };
    const seriesCols: ResponseColumn[] = block.series.map((s, idx) => ({
      id: `s${idx + 1}`,
      label: s.label,
      type: s.scale > 0 ? 'decimal' : 'integer',
      scale: s.scale,
      unit: s.unit,
      currency: s.currency,
    }));
    const builtRows: ResponseTableCell[][] = Array.from({ length: pointLen }, (_, rowIdx) => [
      block.series[0]?.points[rowIdx]?.label ?? null,
      ...block.series.map(s => s.points[rowIdx]?.value ?? null),
    ]);
    const declaredCount = block.meta ? Number(block.meta.groupCount) || pointLen : pointLen;
    return {
      columns: [categoryCol, ...seriesCols],
      rows: builtRows,
      totalRows: Math.max(builtRows.length, declaredCount),
    };
  }, [block]);

  return (
    <div style={{ display: 'grid', gap: 'var(--space-3)', minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--space-2)' }}>
        <UiTabs
          variant="segmented"
          label={`${block.title} view`}
          tabs={CHART_VIEW_TABS}
          activeId={viewMode}
          onSelect={id => {
            if (id === 'chart' || id === 'table') {
              setViewMode(id);
            }
          }}
        />
      </div>
      {viewMode === 'chart' ? (
        <AnalyticsChart block={block} compact />
      ) : (
        <ResponseTable
          columns={columns}
          rows={rows}
          totalRows={totalRows}
          mode="inline"
          onExpand={onExpand}
        />
      )}
    </div>
  );
}

function renderDefaultBlockBody(
  block: BoundResponseBlock,
  context: RichBlockBodyContext,
): ReactNode {
  switch (block.kind) {
    case 'metric-strip':
      return (
        <ResponseFacts
          block={block}
          workspace={context.workspace}
          threadId={context.threadId}
          revision={context.revision}
          turnId={context.turnId}
          turnEvidence={context.turnEvidence}
          lockEpoch={context.lockEpoch}
        />
      );
    case 'chart':
      return (
        <RichChartBlock
          block={block}
          onExpand={
            context.onOpenWorkspace
              ? triggerEl => context.onOpenWorkspace?.(context.turnId, block.blockId, triggerEl)
              : undefined
          }
        />
      );
    case 'table':
      return (
        <ResponseTable
          block={block}
          mode="inline"
          onExpand={
            context.onOpenWorkspace
              ? triggerEl => context.onOpenWorkspace?.(context.turnId, block.blockId, triggerEl)
              : undefined
          }
        />
      );
    case 'sheet':
      return (
        <div className="vl-sheet-inline-preview">
          <p className="vl-text-meta vl-tabular">
            {block.sheetName ? `${block.sheetName} · ` : ''}
            Page {block.page} ({block.rows.length} of {block.totalRows} rows)
          </p>
          {block.rows.length > 0 ? (
            <ResponseTable
              columns={block.columns.slice(0, 32)}
              rows={block.rows.slice(0, 8).map(r => r.cells)}
              totalRows={block.totalRows}
              mode="inline"
              onExpand={
                context.onOpenWorkspace
                  ? triggerEl => context.onOpenWorkspace?.(context.turnId, block.blockId, triggerEl)
                  : undefined
              }
            />
          ) : null}
        </div>
      );
    case 'diagram':
      return <ResponseDiagram block={block} mode="inline" />;
    case 'callout':
      return (
        <ResponseFacts
          block={block}
          workspace={context.workspace}
          threadId={context.threadId}
          revision={context.revision}
          turnId={context.turnId}
          turnEvidence={context.turnEvidence}
          lockEpoch={context.lockEpoch}
        />
      );
    case 'reference-preview':
      return (
        <ResponsePreview
          block={block}
          workspace={context.workspace}
          threadId={context.threadId}
          revision={context.revision}
          turnId={context.turnId}
          turnEvidence={context.turnEvidence}
          lockEpoch={context.lockEpoch}
          mode="inline"
          onOpenWorkspace={
            context.onOpenWorkspace
              ? triggerEl => context.onOpenWorkspace?.(context.turnId, block.blockId, triggerEl)
              : undefined
          }
        />
      );
  }
}

interface RichBlockCardProps {
  turnId: string;
  turnEvidence: readonly Source[];
  block: BoundResponseBlock;
  workspace?: LocalWorkspace | undefined;
  threadId?: string | undefined;
  revision?: number | undefined;
  lockEpoch: number;
  onOpenWorkspace?: RichResponseOpenHandler | undefined;
  renderBlockBody?: ((block: BoundResponseBlock) => ReactNode) | undefined;
}

function ArtifactCardSkeleton({ kind }: { kind: ResponseBlockKind }) {
  const mod =
    kind === 'chart'
      ? 'chart'
      : kind === 'diagram'
        ? 'diagram'
        : kind === 'sheet'
          ? 'sheet'
          : kind === 'table'
            ? 'table'
            : 'preview';
  return (
    <div className={`vl-artifact-skeleton vl-artifact-skeleton--${mod}`}>
      <UiSkeleton lines={3} />
    </div>
  );
}

function RichBlockCard({
  turnId,
  turnEvidence,
  block,
  workspace,
  threadId,
  revision,
  lockEpoch,
  onOpenWorkspace,
  renderBlockBody,
}: RichBlockCardProps) {
  const obs = observedBadge(block.observed);
  const ground = groundingBadge(block.grounding);
  const expandable = isExpandableResponseBlock(block);

  return (
    <section className="vl-card vl-rich-card vl-artifact-card" aria-label={block.title}>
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
        <Suspense fallback={<ArtifactCardSkeleton kind={block.kind} />}>
          {renderBlockBody
            ? renderBlockBody(block)
            : renderDefaultBlockBody(block, {
                turnId,
                turnEvidence,
                workspace,
                threadId,
                revision,
                lockEpoch,
                onOpenWorkspace,
              })}
        </Suspense>
      </div>
      {renderCardFooter(block)}
    </section>
  );
}

export function RichResponse({
  turn,
  displayText,
  streaming = false,
  workspace,
  threadId,
  revision,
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
                turnEvidence={turn.evidence}
                block={block}
                workspace={workspace}
                threadId={threadId}
                revision={revision}
                lockEpoch={lockEpoch}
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
