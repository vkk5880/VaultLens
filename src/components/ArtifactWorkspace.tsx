import {
  Suspense,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { Source } from '../core/contracts/domain';
import {
  MAX_CHART_POINTS,
  MAX_RESPONSE_BLOCKS,
  type BoundChartSeries,
  type BoundResponseBlock,
  type ObservedEngine,
  type ResponseBlockKind,
  type ResponseColumn,
  type ResponseGrounding,
} from '../core/contracts/response-blocks';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { Turn } from '../core/storage/schema';
import type { AnalyticsResult } from '../core/tools/analytics-result';
import { AnalyticsChart, type AnalyticsExportOutcome } from './AnalyticsChart';
import { parseDiagramOutline, ResponseDiagram } from './ResponseDiagram';
import { ResponseFacts } from './ResponseFacts';
import { ResponsePreview } from './ResponsePreview';
import { ResponseTable, type ResponseTableCell } from './ResponseTable';
import { SaveNote } from './SaveNote';
import { SourceViewer } from './SourceViewer';
import {
  SpreadsheetResult,
  type SheetSelectionSummary,
} from './SpreadsheetResult';
import { UiButton, type UiIconName } from './UiButton';
import { UiSkeleton, UiToastStatus } from './UiFeedback';
import { UiDialog } from './UiOverlay';
import { UiStatusPill, UiTabs, type UiStatusTone, type UiTabItem } from './UiStatus';
import './response-artifacts.css';

export type ArtifactWorkspaceTabId =
  | 'chart'
  | 'table'
  | 'sheet'
  | 'diagram'
  | 'outline'
  | 'source'
  | 'preview';

export interface ArtifactFollowUpContext {
  readonly threadId: string;
  readonly revision: number;
  readonly turnId: string;
  readonly blockId: string;
  readonly title: string;
  readonly blockKind: ResponseBlockKind;
  readonly source: Source | null;
  readonly selectionRange?: string | undefined;
  readonly selectionCount?: number | undefined;
}

export interface ArtifactWorkspaceProps {
  workspace?: LocalWorkspace | undefined;
  threadId: string;
  revision: number;
  turn: Turn;
  activeBlockId: string;
  onSelectBlock: (blockId: string) => void;
  onClose: () => void;
  onChanged?: (() => Promise<void>) | undefined;
  lockEpoch?: number | undefined;
  storagePolicy?: 'NORMAL' | 'VAULT' | undefined;
  returnFocusRef?: RefObject<HTMLElement | null> | undefined;
  analyticsResults?: ReadonlyMap<string, AnalyticsResult> | undefined;
  onAskFollowUp?: ((context: ArtifactFollowUpContext) => void) | undefined;
  onExportCsv?:
    | ((result: AnalyticsResult, signal: AbortSignal) => Promise<AnalyticsExportOutcome>)
    | undefined;
}

const ALLOWED_KINDS: ReadonlySet<ResponseBlockKind> = new Set([
  'metric-strip',
  'chart',
  'table',
  'sheet',
  'diagram',
  'callout',
  'reference-preview',
]);

function observedMeta(observed: ObservedEngine): {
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

function isTablePlottable(block: Extract<BoundResponseBlock, { kind: 'table' }>): boolean {
  const rows = block.rows ?? block.previewRows;
  if (rows.length === 0 || rows.length > MAX_CHART_POINTS) return false;
  return block.columns.some(col => col.type === 'integer' || col.type === 'decimal');
}

function buildChartSeriesFromTable(
  block: Extract<BoundResponseBlock, { kind: 'table' }>,
): BoundChartSeries[] {
  const rows = block.rows ?? block.previewRows;
  const numericCols = block.columns
    .map((col, idx) => ({ col, idx }))
    .filter(item => item.col.type === 'integer' || item.col.type === 'decimal')
    .slice(0, 5);
  return numericCols.map(({ col, idx }) => ({
    label: col.label,
    scale: col.scale,
    unit: col.unit,
    currency: col.currency,
    points: rows.slice(0, MAX_CHART_POINTS).map((row, rIdx) => ({
      label: row[0] !== null && row[0] !== undefined ? String(row[0]) : `Row ${rIdx + 1}`,
      value: typeof row[idx] === 'string' ? row[idx] : null,
    })),
  }));
}

function buildTableFromChart(block: Extract<BoundResponseBlock, { kind: 'chart' }>): {
  columns: ResponseColumn[];
  rows: ResponseTableCell[][];
  totalRows: number;
} {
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
  const rows: ResponseTableCell[][] = Array.from({ length: pointLen }, (_, rowIdx) => [
    block.series[0]?.points[rowIdx]?.label ?? null,
    ...block.series.map(s => s.points[rowIdx]?.value ?? null),
  ]);
  const declaredCount = block.meta ? Number(block.meta.groupCount) || pointLen : pointLen;
  return {
    columns: [categoryCol, ...seriesCols],
    rows,
    totalRows: Math.max(rows.length, declaredCount),
  };
}

function buildTableFromMetricStrip(
  block: Extract<BoundResponseBlock, { kind: 'metric-strip' }>,
): {
  columns: ResponseColumn[];
  rows: ResponseTableCell[][];
} {
  const columns: ResponseColumn[] = [
    { id: 'metric', label: 'Metric', type: 'string', scale: 0, unit: null, currency: null },
    { id: 'value', label: 'Value', type: 'string', scale: 0, unit: null, currency: null },
    { id: 'unit', label: 'Unit / Currency', type: 'string', scale: 0, unit: null, currency: null },
    { id: 'notes', label: 'Details', type: 'string', scale: 0, unit: null, currency: null },
  ];
  const rows: ResponseTableCell[][] = block.items.map(item => [
    item.label,
    item.value,
    item.currency ?? item.unit ?? null,
    [
      item.denominator ? `n = ${item.denominator}` : '',
      item.caption ?? '',
      item.rounded ? 'Rounded' : '',
    ]
      .filter(Boolean)
      .join(' · ') || null,
  ]);
  return { columns, rows };
}

function getApplicableTabs(block: BoundResponseBlock): UiTabItem[] {
  const hasSourceTab =
    block.kind === 'reference-preview'
      ? true
      : block.sources.length > 0 || ('meta' in block && block.meta !== undefined);

  switch (block.kind) {
    case 'chart': {
      const tabs: UiTabItem[] = [
        { id: 'chart', label: 'Chart', icon: 'chart' },
        { id: 'table', label: 'Table', icon: 'table' },
      ];
      if (block.meta?.datasetId || block.sources.length > 0) {
        tabs.push({ id: 'sheet', label: 'Sheet', icon: 'table' });
      }
      if (hasSourceTab) tabs.push({ id: 'source', label: 'Source', icon: 'document' });
      return tabs;
    }
    case 'table': {
      const tabs: UiTabItem[] = [{ id: 'table', label: 'Table', icon: 'table' }];
      if (isTablePlottable(block)) {
        tabs.push({ id: 'chart', label: 'Chart', icon: 'chart' });
      }
      if (block.meta?.datasetId || block.sources.length > 0) {
        tabs.push({ id: 'sheet', label: 'Sheet', icon: 'table' });
      }
      if (hasSourceTab) tabs.push({ id: 'source', label: 'Source', icon: 'document' });
      return tabs;
    }
    case 'sheet': {
      const tabs: UiTabItem[] = [{ id: 'sheet', label: 'Sheet', icon: 'table' }];
      if (block.rows.length > 0) {
        tabs.push({ id: 'table', label: 'Table', icon: 'table' });
      }
      if (hasSourceTab) tabs.push({ id: 'source', label: 'Source', icon: 'document' });
      return tabs;
    }
    case 'diagram': {
      const tabs: UiTabItem[] = [
        { id: 'diagram', label: 'Diagram', icon: 'expand' },
        { id: 'outline', label: 'Outline', icon: 'note' },
      ];
      if (hasSourceTab) tabs.push({ id: 'source', label: 'Source', icon: 'document' });
      return tabs;
    }
    case 'metric-strip': {
      const tabs: UiTabItem[] = [{ id: 'table', label: 'Table', icon: 'table' }];
      if (hasSourceTab) tabs.push({ id: 'source', label: 'Source', icon: 'document' });
      return tabs;
    }
    case 'callout': {
      const tabs: UiTabItem[] = [{ id: 'preview', label: 'Preview', icon: 'note' }];
      if (hasSourceTab) tabs.push({ id: 'source', label: 'Source', icon: 'document' });
      return tabs;
    }
    case 'reference-preview': {
      return [
        { id: 'preview', label: 'Preview', icon: 'document' },
        { id: 'source', label: 'Source', icon: 'info' },
      ];
    }
  }
}

function blockSources(block: BoundResponseBlock): readonly Source[] {
  return block.kind === 'reference-preview' ? [block.source] : block.sources;
}

export function ArtifactWorkspace({
  workspace,
  threadId,
  revision,
  turn,
  activeBlockId,
  onSelectBlock,
  onClose,
  onChanged,
  lockEpoch = 0,
  storagePolicy = 'NORMAL',
  returnFocusRef,
  analyticsResults,
  onAskFollowUp,
  onExportCsv,
}: ArtifactWorkspaceProps) {
  const studioId = useId();
  const rootRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const returnFocusPropRef = useRef(returnFocusRef);
  returnFocusPropRef.current = returnFocusRef;
  const exportAbortRef = useRef<AbortController | null>(null);
  const exportReviewRef = useRef<((accepted: boolean) => void) | null>(null);

  const turnBlocks = useMemo(
    () =>
      (turn.blocks ?? [])
        .filter(block => ALLOWED_KINDS.has(block.kind))
        .slice(0, MAX_RESPONSE_BLOCKS),
    [turn.blocks],
  );

  const activeIndex = useMemo(() => {
    const idx = turnBlocks.findIndex(block => block.blockId === activeBlockId);
    return idx >= 0 ? idx : 0;
  }, [turnBlocks, activeBlockId]);

  const activeBlock = turnBlocks[activeIndex] ?? null;

  const applicableTabs = useMemo(
    () =>
      activeBlock
        ? getApplicableTabs(activeBlock).map(tab => ({
            ...tab,
            panelId: `${studioId}-panel`,
          }))
        : [],
    [activeBlock, studioId],
  );

  const [activeTab, setActiveTab] = useState<string>(applicableTabs[0]?.id ?? 'preview');
  const [activeSelection, setActiveSelection] = useState<SheetSelectionSummary | null>(null);
  const [actionStatus, setActionStatus] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [exportReview, setExportReview] = useState<{
    filename: string;
    csv: string;
    bytes: number;
    revision: number;
    resolve: (accepted: boolean) => void;
  } | null>(null);

  useEffect(() => {
    setActiveTab(applicableTabs[0]?.id ?? 'preview');
  }, [activeBlock?.blockId, applicableTabs]);

  useEffect(() => {
    exportAbortRef.current?.abort();
    exportAbortRef.current = null;
    exportReviewRef.current?.(false);
    exportReviewRef.current = null;
    setExportReview(null);
    setExportBusy(false);
    setActiveSelection(null);
    setActionStatus('');
  }, [workspace, threadId, revision, turn.id, activeBlock?.blockId, lockEpoch]);

  useEffect(
    () => () => {
      exportAbortRef.current?.abort();
      exportAbortRef.current = null;
      exportReviewRef.current?.(false);
      exportReviewRef.current = null;
    },
    [],
  );

  // Docked keyboard Escape dismissal and focus restoration when outside UiDrawer modal
  useEffect(() => {
    const inModalPortal = Boolean(rootRef.current?.closest('.vl-overlay-portal'));
    if (inModalPortal) return;

    const capturedTrigger =
      returnFocusPropRef.current?.current ??
      (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    function handleWindowKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || event.key !== 'Escape') return;
      if (document.querySelector('.vl-overlay-dialog')) return;
      event.preventDefault();
      onCloseRef.current();
    }

    window.addEventListener('keydown', handleWindowKeyDown);
    return () => {
      window.removeEventListener('keydown', handleWindowKeyDown);
      const restoreTarget = returnFocusPropRef.current?.current ?? capturedTrigger;
      if (restoreTarget && restoreTarget.isConnected) {
        restoreTarget.focus();
      }
    };
  }, []);

  const boundAnalyticsResult = activeBlock ? analyticsResults?.get(activeBlock.blockId) : undefined;
  const canDelegateExport =
    storagePolicy === 'NORMAL' &&
    boundAnalyticsResult !== undefined &&
    (typeof onExportCsv === 'function' || typeof workspace?.exportAttachmentCsv === 'function');

  const delegatedExportHandler = useMemo<
    ((result: AnalyticsResult, signal: AbortSignal) => Promise<AnalyticsExportOutcome>) | undefined
  >(() => {
    if (storagePolicy !== 'NORMAL') return undefined;
    if (typeof onExportCsv === 'function') return onExportCsv;
    if (!workspace || typeof workspace.exportAttachmentCsv !== 'function') return undefined;
    return async (targetResult, signal) => {
      const outcome = await workspace.exportAttachmentCsv(
        targetResult,
        review =>
          new Promise<boolean>(resolve => {
            if (signal.aborted) {
              resolve(false);
              return;
            }
            const onAbort = () => {
              if (exportReviewRef.current === finish) {
                exportReviewRef.current = null;
              }
              setExportReview(prev => (prev?.resolve === finish ? null : prev));
              resolve(false);
            };
            const finish = (accepted: boolean) => {
              signal.removeEventListener('abort', onAbort);
              if (exportReviewRef.current === finish) {
                exportReviewRef.current = null;
              }
              setExportReview(null);
              resolve(accepted);
            };
            signal.addEventListener('abort', onAbort, { once: true });
            exportReviewRef.current = finish;
            setExportReview({
              filename: review.filename,
              csv: review.csv,
              bytes: review.bytes,
              revision: review.source.revision,
              resolve: finish,
            });
          }),
        signal,
      );
      return outcome.status;
    };
  }, [storagePolicy, onExportCsv, workspace]);

  const handleCopySelectionTsv = useCallback(
    async (summary: SheetSelectionSummary) => {
      if (storagePolicy !== 'NORMAL') {
        setActionStatus('Clipboard copy denied by storage policy.');
        return;
      }
      if (
        typeof navigator === 'undefined' ||
        !navigator.clipboard ||
        typeof navigator.clipboard.writeText !== 'function'
      ) {
        setActionStatus('Clipboard unavailable.');
        return;
      }
      try {
        await navigator.clipboard.writeText(summary.tsv);
        setActionStatus(`Copied ${summary.selectedCount} cells (formula-neutral TSV).`);
      } catch {
        setActionStatus('Clipboard unavailable.');
      }
    },
    [storagePolicy],
  );

  const handleStudioExportCsv = useCallback(() => {
    if (
      !canDelegateExport ||
      !delegatedExportHandler ||
      !boundAnalyticsResult ||
      exportBusy ||
      exportAbortRef.current
    ) {
      return;
    }
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportBusy(true);
    setActionStatus('Authorizing local CSV export…');
    void delegatedExportHandler(boundAnalyticsResult, controller.signal)
      .then(outcome => {
        if (controller.signal.aborted) return;
        if (outcome === 'applied') {
          setActionStatus('Formula-neutral CSV exported locally.');
        } else if (outcome === 'cancelled') {
          setActionStatus('CSV export cancelled — no file was created.');
        } else if (outcome === 'denied') {
          setActionStatus('CSV export denied by privacy policy or stale source.');
        } else {
          setActionStatus('CSV export unavailable or failed.');
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setActionStatus('CSV export denied or unavailable.');
        }
      })
      .finally(() => {
        if (exportAbortRef.current === controller) {
          exportAbortRef.current = null;
          if (!controller.signal.aborted) setExportBusy(false);
        }
      });
  }, [canDelegateExport, delegatedExportHandler, boundAnalyticsResult, exportBusy]);

  if (!activeBlock || storagePolicy !== 'NORMAL' || turn.role !== 'assistant' || turn.status !== 'complete') {
    return null;
  }

  const obs = observedMeta(activeBlock.observed);
  const ground = groundingMeta(activeBlock.grounding);
  const resolvedTab = applicableTabs.some(t => t.id === activeTab)
    ? activeTab
    : (applicableTabs[0]?.id ?? 'preview');
  const sources = blockSources(activeBlock);
  const coverageMeta = 'meta' in activeBlock ? activeBlock.meta : undefined;
  const supportsExportButton =
    activeBlock.kind === 'chart' || activeBlock.kind === 'table' || activeBlock.kind === 'sheet';

  const triggerFollowUp = (selection?: SheetSelectionSummary | null) => {
    if (!onAskFollowUp || storagePolicy !== 'NORMAL') return;
    onAskFollowUp({
      threadId,
      revision,
      turnId: turn.id,
      blockId: activeBlock.blockId,
      title: activeBlock.title,
      blockKind: activeBlock.kind,
      source: sources[0] ?? null,
      ...(selection
        ? {
            selectionRange: selection.rangeLabel,
            selectionCount: selection.selectedCount,
          }
        : {}),
    });
  };

  function renderActiveTabBody() {
    if (!activeBlock) return null;

    if (resolvedTab === 'source') {
      return (
        <div className="vl-studio-sources">
          {coverageMeta && (
            <dl className="vl-studio-meta-dl">
              <div className="vl-studio-meta-row">
                <dt>Revision</dt>
                <dd className="vl-tabular">rev {coverageMeta.revision}</dd>
              </div>
              <div className="vl-studio-meta-row">
                <dt>Matching rows</dt>
                <dd className="vl-tabular">{coverageMeta.filteredRows}</dd>
              </div>
              <div className="vl-studio-meta-row">
                <dt>Groups</dt>
                <dd className="vl-tabular">{coverageMeta.groupCount}</dd>
              </div>
              {coverageMeta.worksheet && (
                <div className="vl-studio-meta-row">
                  <dt>Worksheet</dt>
                  <dd>{coverageMeta.worksheet}</dd>
                </div>
              )}
            </dl>
          )}
          {sources.length > 0 ? (
            <div className="vl-facts-sources" aria-label="Verified sources">
              {sources.map((src, idx) =>
                workspace ? (
                  <SourceViewer
                    key={`${src.id}:${src.revision}:${src.page ?? 'na'}:${idx}:${lockEpoch}`}
                    workspace={workspace}
                    thread={threadId}
                    revision={revision}
                    turn={turn.id}
                    reference={src}
                    label={`Source ${idx + 1}`}
                    lockEpoch={lockEpoch}
                  />
                ) : (
                  <UiStatusPill
                    key={`${src.id}:${src.revision}:${idx}`}
                    tone="neutral"
                    icon="document"
                    label={`Source ${idx + 1} · rev ${src.revision}${src.page !== undefined ? ` · p.${src.page}` : ''}`}
                  />
                ),
              )}
            </div>
          ) : (
            <p className="vl-text-meta">No individual record citations attached to this block.</p>
          )}
        </div>
      );
    }

    switch (activeBlock.kind) {
      case 'chart': {
        if (resolvedTab === 'table') {
          const tableData = buildTableFromChart(activeBlock);
          return (
            <ResponseTable
              columns={tableData.columns}
              rows={tableData.rows}
              totalRows={tableData.totalRows}
              mode="workspace"
            />
          );
        }
        if (resolvedTab === 'sheet') {
          return (
            <SpreadsheetResult
              workspace={workspace}
              datasetId={activeBlock.meta?.datasetId ?? activeBlock.sources[0]?.id}
              datasetRevision={activeBlock.meta?.revision ?? activeBlock.sources[0]?.revision}
              preferredSheetName={activeBlock.meta?.worksheet}
              result={boundAnalyticsResult}
              block={activeBlock}
              lockEpoch={lockEpoch}
              onSelectionChange={setActiveSelection}
              onCopySelection={summary => void handleCopySelectionTsv(summary)}
              onAskSelection={onAskFollowUp ? summary => triggerFollowUp(summary) : undefined}
            />
          );
        }
        return (
          <AnalyticsChart
            block={activeBlock}
            result={boundAnalyticsResult}
            onExport={canDelegateExport ? delegatedExportHandler : undefined}
          />
        );
      }
      case 'table': {
        if (resolvedTab === 'chart') {
          const series = buildChartSeriesFromTable(activeBlock);
          return <AnalyticsChart series={series} orderedDomain={false} kind="bar" />;
        }
        if (resolvedTab === 'sheet') {
          return (
            <SpreadsheetResult
              workspace={workspace}
              datasetId={activeBlock.meta?.datasetId ?? activeBlock.sources[0]?.id}
              datasetRevision={activeBlock.meta?.revision ?? activeBlock.sources[0]?.revision}
              preferredSheetName={activeBlock.meta?.worksheet}
              result={boundAnalyticsResult}
              block={activeBlock}
              lockEpoch={lockEpoch}
              onSelectionChange={setActiveSelection}
              onCopySelection={summary => void handleCopySelectionTsv(summary)}
              onAskSelection={onAskFollowUp ? summary => triggerFollowUp(summary) : undefined}
            />
          );
        }
        return <ResponseTable block={activeBlock} result={boundAnalyticsResult} mode="workspace" />;
      }
      case 'sheet': {
        if (resolvedTab === 'table') {
          return (
            <ResponseTable
              columns={activeBlock.columns}
              rows={activeBlock.rows.map(row => row.cells)}
              totalRows={activeBlock.totalRows}
              mode="workspace"
            />
          );
        }
        return (
          <SpreadsheetResult
            workspace={workspace}
            datasetId={activeBlock.meta?.datasetId ?? activeBlock.sources[0]?.id}
            datasetRevision={activeBlock.meta?.revision ?? activeBlock.sources[0]?.revision}
            preferredSheetName={activeBlock.sheetName ?? activeBlock.meta?.worksheet}
            result={boundAnalyticsResult}
            block={activeBlock}
            lockEpoch={lockEpoch}
            onSelectionChange={setActiveSelection}
            onCopySelection={summary => void handleCopySelectionTsv(summary)}
            onAskSelection={onAskFollowUp ? summary => triggerFollowUp(summary) : undefined}
          />
        );
      }
      case 'diagram': {
        if (resolvedTab === 'outline') {
          const outline = parseDiagramOutline(activeBlock.source, activeBlock.archetype);
          return (
            <div className="vl-diagram__outline" aria-label={`${activeBlock.title} outline`}>
              <div className="vl-diagram__outline-group">
                <strong className="vl-text-meta">Nodes ({outline.nodes.length})</strong>
                {outline.nodes.length === 0 ? (
                  <p className="vl-text-meta">No structured nodes parsed.</p>
                ) : (
                  <ul className="vl-diagram__outline-list">
                    {outline.nodes.map(node => (
                      <li key={node.id} className="vl-diagram__outline-item" tabIndex={0}>
                        <span className="vl-diagram__outline-id">{node.id}</span>
                        <span>{node.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <div className="vl-diagram__outline-group">
                <strong className="vl-text-meta">Relationships ({outline.edges.length})</strong>
                {outline.edges.length === 0 ? (
                  <p className="vl-text-meta">No directed relationships parsed.</p>
                ) : (
                  <ul className="vl-diagram__outline-list">
                    {outline.edges.map((edge, idx) => (
                      <li
                        key={`${edge.from}-${edge.to}-${idx}`}
                        className="vl-diagram__outline-item"
                        tabIndex={0}
                      >
                        <span className="vl-diagram__outline-id">{edge.from}</span>
                        <span>→</span>
                        <span className="vl-diagram__outline-id">{edge.to}</span>
                        {edge.label ? <span>({edge.label})</span> : null}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
              <pre className="vl-rich-card__pre">
                <code>{activeBlock.source}</code>
              </pre>
            </div>
          );
        }
        return <ResponseDiagram block={activeBlock} mode="workspace" />;
      }
      case 'metric-strip': {
        const tableData = buildTableFromMetricStrip(activeBlock);
        return (
          <ResponseTable
            columns={tableData.columns}
            rows={tableData.rows}
            totalRows={tableData.rows.length}
            mode="workspace"
          />
        );
      }
      case 'callout':
        return (
          <ResponseFacts
            block={activeBlock}
            workspace={workspace}
            threadId={threadId}
            revision={revision}
            turnId={turn.id}
            turnEvidence={turn.evidence}
            lockEpoch={lockEpoch}
          />
        );
      case 'reference-preview':
        return (
          <ResponsePreview
            block={activeBlock}
            workspace={workspace}
            threadId={threadId}
            revision={revision}
            turnId={turn.id}
            turnEvidence={turn.evidence}
            lockEpoch={lockEpoch}
            mode="workspace"
            onChanged={onChanged}
          />
        );
    }
  }

  return (
    <section
      ref={rootRef}
      className="vl-artifact-studio"
      aria-label={`Artifact studio: ${activeBlock.title}`}
    >
      <header className="vl-artifact-studio__header">
        <div className="vl-artifact-studio__title-row">
          <div className="vl-artifact-studio__title-group">
            <h2 className="vl-heading-section vl-artifact-studio__title">{activeBlock.title}</h2>
            <div className="vl-artifact-studio__badges">
              <UiStatusPill tone={obs.tone} icon={obs.icon} label={obs.label} />
              <UiStatusPill tone={ground.tone} icon={ground.icon} label={ground.label} />
            </div>
          </div>
          <UiButton
            variant="icon"
            icon="close"
            aria-label="Close artifact workspace"
            tooltip="Close artifact workspace"
            onClick={onClose}
          />
        </div>

        <div className="vl-artifact-studio__actions" aria-label="Artifact actions">
          {onAskFollowUp && storagePolicy === 'NORMAL' && (
            <UiButton
              variant="outline"
              icon="chat"
              iconSize={16}
              onClick={() => triggerFollowUp(activeSelection)}
            >
              {activeSelection ? 'Ask about selection' : 'Ask about this artifact'}
            </UiButton>
          )}
          {sources.length > 0 && applicableTabs.some(t => t.id === 'source') && (
            <UiButton
              variant="ghost"
              icon="document"
              iconSize={16}
              onClick={() => setActiveTab('source')}
            >
              Open source
            </UiButton>
          )}
          {workspace &&
            storagePolicy === 'NORMAL' &&
            turn.role === 'assistant' &&
            turn.status === 'complete' && (
              <SaveNote
                workspace={workspace}
                thread={threadId}
                revision={revision}
                turn={turn}
                onSaved={onChanged ?? (async () => {})}
                disabled={false}
                lockEpoch={lockEpoch}
              />
            )}
          {supportsExportButton && (
            <UiButton
              variant="outline"
              disabled={!canDelegateExport || exportBusy}
              busy={exportBusy}
              tooltip={
                canDelegateExport
                  ? undefined
                  : 'CSV export unavailable — requires host transfer authorization.'
              }
              onClick={handleStudioExportCsv}
            >
              Export formula-neutral CSV
            </UiButton>
          )}
        </div>

        {actionStatus ? <UiToastStatus message={actionStatus} /> : null}

        {turnBlocks.length > 1 && (
          <nav
            aria-label="Artifacts in this response"
            className="vl-artifact-studio__switcher"
          >
            <UiButton
              variant="ghost"
              icon="chevron"
              disabled={activeIndex <= 0}
              onClick={() => {
                const prev = turnBlocks[activeIndex - 1];
                if (prev) onSelectBlock(prev.blockId);
              }}
            >
              Previous
            </UiButton>
            <div className="vl-artifact-studio__pills">
              {turnBlocks.map((item, idx) => {
                const selected = item.blockId === activeBlock.blockId;
                return (
                  <button
                    key={item.blockId}
                    type="button"
                    aria-pressed={selected}
                    className={selected ? 'vl-chip vl-selected' : 'vl-chip'}
                    onClick={() => onSelectBlock(item.blockId)}
                  >
                    <span className="vl-chip__index">
                      [{idx + 1}/{turnBlocks.length}]
                    </span>
                    <span className="vl-chip__label">{item.title}</span>
                  </button>
                );
              })}
            </div>
            <UiButton
              variant="ghost"
              icon="chevron"
              iconPosition="end"
              disabled={activeIndex >= turnBlocks.length - 1}
              onClick={() => {
                const next = turnBlocks[activeIndex + 1];
                if (next) onSelectBlock(next.blockId);
              }}
            >
              Next
            </UiButton>
          </nav>
        )}

        <UiTabs
          variant="underline"
          label="Artifact view"
          tabs={applicableTabs}
          activeId={resolvedTab}
          onSelect={setActiveTab}
        />
      </header>

      <div
        id={`${studioId}-panel`}
        role="tabpanel"
        aria-label={`${activeBlock.title} ${resolvedTab} view`}
        className="vl-artifact-studio__body"
      >
        <Suspense
          fallback={
            <div className="vl-artifact-skeleton vl-artifact-skeleton--sheet">
              <UiSkeleton lines={4} />
            </div>
          }
        >
          {renderActiveTabBody()}
        </Suspense>
      </div>

      {exportReview && (
        <UiDialog
          open
          title="Confirm authorized CSV export"
          description={`Review exact formula-neutral CSV (${exportReview.filename}, ${exportReview.bytes} bytes, rev ${exportReview.revision}) before local export.`}
          onClose={() => exportReview.resolve(false)}
          footer={
            <>
              <UiButton variant="outline" onClick={() => exportReview.resolve(false)}>
                Cancel
              </UiButton>
              <UiButton
                variant="primary"
                icon="check"
                onClick={() => exportReview.resolve(true)}
              >
                Export reviewed CSV
              </UiButton>
            </>
          }
        >
          <pre className="vl-analytics-pre">{exportReview.csv}</pre>
        </UiDialog>
      )}
    </section>
  );
}
