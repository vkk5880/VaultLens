import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import {
  MAX_SHEET_PAGE_ROWS,
  type BoundResponseBlock,
  type ResponseColumn,
} from '../core/contracts/response-blocks';
import type {
  DatasetPage,
  WorkbookSheetPage,
} from '../core/knowledge/analytics-client';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { resultHeaders } from '../core/tools/analytics-export';
import type { AnalyticsResult } from '../core/tools/analytics-result';
import { checkedDecimal, formatDecimal, minorUnits } from '../core/tools/decimal';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiSearchInput } from './UiField';
import { UiStatusPill, UiTabs } from './UiStatus';
import './response-artifacts.css';

export type SheetCellValue = string | boolean | null;

export interface SheetSelectionSummary {
  readonly selectedCount: number;
  readonly nonNullCount: number;
  readonly rangeLabel: string;
  readonly sum: string | null;
  readonly min: string | null;
  readonly max: string | null;
  readonly unitOrCurrency: string | null;
  readonly scale: number;
  readonly tsv: string;
}

export interface SpreadsheetResultProps {
  workspace?: LocalWorkspace | undefined;
  datasetId?: string | undefined;
  datasetRevision?: number | undefined;
  preferredSheetName?: string | undefined;
  result?: AnalyticsResult | undefined;
  block?: BoundResponseBlock | undefined;
  lockEpoch?: number | undefined;
  pageSize?: number | undefined;
  onSelectionChange?: ((summary: SheetSelectionSummary | null) => void) | undefined;
  onAskSelection?: ((summary: SheetSelectionSummary) => void) | undefined;
  onCopySelection?: ((summary: SheetSelectionSummary) => void) | undefined;
}

interface SheetRowModel {
  readonly rowNumber: number;
  readonly cells: readonly SheetCellValue[];
  readonly formulaCached?: readonly boolean[] | undefined;
}

interface SheetGridModel {
  readonly mode: 'dataset' | 'workbook' | 'result' | 'block';
  readonly columns: readonly ResponseColumn[];
  readonly rows: readonly SheetRowModel[];
  readonly totalRows: number;
  readonly page: number;
  readonly pageSize: number;
  readonly partial: boolean;
  readonly dateSystem?: '1900' | '1904' | undefined;
  readonly cachedFormulas: boolean;
  readonly cachedFormulasNotice?: string | null | undefined;
  readonly sheetNames?: readonly string[] | undefined;
  readonly activeSheetName?: string | undefined;
}

interface CellRange {
  anchorRow: number;
  anchorCol: number;
  focusRow: number;
  focusCol: number;
}

function columnCoordinate(index: number): string {
  let value = index;
  let label = '';
  while (value > 0) {
    const rem = (value - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    value = Math.floor((value - 1) / 26);
  }
  return label;
}

function boundHeaderLabel(value: string, max = 256): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function columnTypeBadge(col: ResponseColumn): string {
  const unitOrCurrency = col.currency ?? col.unit;
  switch (col.type) {
    case 'decimal':
      return `DEC(${col.scale})${unitOrCurrency ? ` · ${unitOrCurrency}` : ''}`;
    case 'integer':
      return `INT${unitOrCurrency ? ` · ${unitOrCurrency}` : ''}`;
    case 'date':
      return 'DATE';
    case 'timestamp':
      return 'TIMESTAMP';
    case 'boolean':
      return 'BOOL';
    case 'string':
      return 'TEXT';
  }
}

function isNumericColumn(col: ResponseColumn): boolean {
  return col.type === 'integer' || col.type === 'decimal';
}

function neutralizeTsvCell(value: string): string {
  const normalized = value.replace(/[\t\r\n]+/g, ' ');
  return /^[\s\u0000-\u001f]*[=+\-@]/u.test(normalized) ? `'${normalized}` : normalized;
}

function fractionDigits(text: string): number {
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

function columnsFromResult(result: AnalyticsResult): ResponseColumn[] {
  const headers = resultHeaders(result);
  const groupCols: ResponseColumn[] = result.query.groups.map(id => {
    const col = result.manifest.columns.find(item => item.id === id);
    if (!col) {
      return {
        id,
        label: id,
        type: 'string',
        scale: 0,
        unit: null,
        currency: null,
      };
    }
    return {
      id: col.id,
      label: boundHeaderLabel(col.label),
      type: col.type,
      scale: col.scale,
      unit: col.unit,
      currency: col.currency,
    };
  });
  const aggCols: ResponseColumn[] = result.query.aggregates.map((agg, idx) => {
    const isCount = agg.op === 'countRows' || agg.op === 'countNonNull';
    const col =
      'column' in agg ? result.manifest.columns.find(item => item.id === agg.column) : undefined;
    return {
      id: `a${idx + 1}`,
      label: boundHeaderLabel(headers[result.query.groups.length + idx] ?? `Aggregate ${idx + 1}`),
      type: isCount ? 'integer' : col?.type === 'integer' ? 'integer' : 'decimal',
      scale: isCount ? 0 : (col?.scale ?? 0),
      unit: isCount ? null : (col?.unit ?? null),
      currency: isCount ? null : (col?.currency ?? null),
    };
  });
  return [...groupCols, ...aggCols];
}

function modelFromResult(result: AnalyticsResult, page: number, pageSize: number): SheetGridModel {
  const columns = columnsFromResult(result);
  const allRows: SheetRowModel[] = result.rows.map((row, idx) => ({
    rowNumber: idx + 1,
    cells: [...row.groups, ...row.aggregates.map(agg => agg.value)],
  }));
  const start = (page - 1) * pageSize;
  return {
    mode: 'result',
    columns,
    rows: allRows.slice(start, start + pageSize),
    totalRows: allRows.length,
    page,
    pageSize,
    partial: result.manifest.partial || result.truncated,
    dateSystem: result.manifest.worksheet?.dateSystem,
    cachedFormulas: result.manifest.worksheet?.cachedFormulas ?? false,
    activeSheetName: result.manifest.worksheet?.name,
  };
}

function modelFromBlock(block: BoundResponseBlock, page: number, pageSize: number): SheetGridModel | null {
  if (block.kind === 'sheet') {
    const start = (page - 1) * pageSize;
    return {
      mode: 'block',
      columns: block.columns,
      rows: block.rows.slice(start, start + pageSize).map(row => ({
        rowNumber: row.rowNumber,
        cells: row.cells,
        formulaCached: row.formulaCached,
      })),
      totalRows: Math.max(block.rows.length, block.totalRows),
      page,
      pageSize,
      partial: block.meta?.partial ?? false,
      dateSystem: block.dateSystem,
      cachedFormulas: block.rows.some(r => r.formulaCached?.some(Boolean) ?? false),
      activeSheetName: block.sheetName,
    };
  }
  if (block.kind === 'table') {
    const sourceRows = block.rows ?? block.previewRows;
    const start = (page - 1) * pageSize;
    return {
      mode: 'block',
      columns: block.columns,
      rows: sourceRows.slice(start, start + pageSize).map((cells, idx) => ({
        rowNumber: start + idx + 1,
        cells,
      })),
      totalRows: Math.max(sourceRows.length, block.totalRows),
      page,
      pageSize,
      partial: block.meta?.partial ?? false,
      cachedFormulas: false,
      activeSheetName: block.meta?.worksheet,
    };
  }
  if (block.kind === 'chart') {
    const columns: ResponseColumn[] = [
      { id: 'category', label: 'Category', type: 'string', scale: 0, unit: null, currency: null },
      ...block.series.map((s, idx) => ({
        id: `s${idx + 1}`,
        label: boundHeaderLabel(s.label),
        type: (s.scale > 0 ? 'decimal' : 'integer') as ResponseColumn['type'],
        scale: s.scale,
        unit: s.unit,
        currency: s.currency,
      })),
    ];
    const pointCount = block.series[0]?.points.length ?? 0;
    const allRows: SheetRowModel[] = Array.from({ length: pointCount }, (_, idx) => ({
      rowNumber: idx + 1,
      cells: [
        block.series[0]?.points[idx]?.label ?? null,
        ...block.series.map(s => s.points[idx]?.value ?? null),
      ],
    }));
    const start = (page - 1) * pageSize;
    return {
      mode: 'block',
      columns,
      rows: allRows.slice(start, start + pageSize),
      totalRows: allRows.length,
      page,
      pageSize,
      partial: block.meta?.partial ?? false,
      cachedFormulas: false,
      activeSheetName: block.meta?.worksheet,
    };
  }
  return null;
}

function computeSelectionSummary(
  selection: CellRange | null,
  rows: readonly SheetRowModel[],
  columns: readonly ResponseColumn[],
): SheetSelectionSummary | null {
  if (!selection || rows.length === 0 || columns.length === 0) return null;
  const minRow = Math.max(0, Math.min(selection.anchorRow, selection.focusRow));
  const maxRow = Math.min(rows.length - 1, Math.max(selection.anchorRow, selection.focusRow));
  const minCol = Math.max(0, Math.min(selection.anchorCol, selection.focusCol));
  const maxCol = Math.min(columns.length - 1, Math.max(selection.anchorCol, selection.focusCol));
  if (minRow > maxRow || minCol > maxCol) return null;

  const selectedCount = (maxRow - minRow + 1) * (maxCol - minCol + 1);
  let nonNullCount = 0;
  const numericValues: { col: ResponseColumn; text: string }[] = [];
  let hasNonNumeric = false;
  const tsvLines: string[] = [];

  for (let r = minRow; r <= maxRow; r++) {
    const row = rows[r];
    if (!row) continue;
    const lineCells: string[] = [];
    for (let c = minCol; c <= maxCol; c++) {
      const col = columns[c];
      const val = row.cells[c] ?? null;
      lineCells.push(val === null ? '' : neutralizeTsvCell(String(val)));
      if (val !== null) {
        nonNullCount++;
        if (col && isNumericColumn(col) && typeof val === 'string') {
          numericValues.push({ col, text: val });
        } else {
          hasNonNumeric = true;
        }
      }
    }
    tsvLines.push(lineCells.join('\t'));
  }

  const startRowNum = rows[minRow]?.rowNumber ?? minRow + 1;
  const endRowNum = rows[maxRow]?.rowNumber ?? maxRow + 1;
  const startCoord = `${columnCoordinate(minCol + 1)}${startRowNum}`;
  const endCoord = `${columnCoordinate(maxCol + 1)}${endRowNum}`;
  const rangeLabel = startCoord === endCoord ? startCoord : `${startCoord}:${endCoord}`;

  let sum: string | null = null;
  let min: string | null = null;
  let max: string | null = null;
  let unitOrCurrency: string | null = null;
  let scale = 0;

  if (!hasNonNumeric && numericValues.length > 0) {
    const firstCol = numericValues[0]!.col;
    const firstCurrency = firstCol.currency ?? null;
    const firstUnit = firstCol.unit ?? null;
    const unitsCompatible = numericValues.every(
      item =>
        (item.col.currency ?? null) === firstCurrency &&
        (item.col.unit ?? null) === firstUnit,
    );
    if (unitsCompatible) {
      let maxScale = 0;
      for (const item of numericValues) {
        maxScale = Math.max(maxScale, item.col.scale, fractionDigits(item.text));
      }
      if (maxScale <= 18) {
        try {
          let runningSum = 0n;
          let runningMin: bigint | null = null;
          let runningMax: bigint | null = null;
          for (const item of numericValues) {
            const units = checkedDecimal(minorUnits(item.text, maxScale));
            runningSum = checkedDecimal(runningSum + units);
            if (runningMin === null || units < runningMin) runningMin = units;
            if (runningMax === null || units > runningMax) runningMax = units;
          }
          if (runningMin !== null && runningMax !== null) {
            sum = formatDecimal(runningSum, maxScale);
            min = formatDecimal(runningMin, maxScale);
            max = formatDecimal(runningMax, maxScale);
            unitOrCurrency = firstCurrency ?? firstUnit;
            scale = maxScale;
          }
        } catch {
          sum = null;
          min = null;
          max = null;
        }
      }
    }
  }

  return {
    selectedCount,
    nonNullCount,
    rangeLabel,
    sum,
    min,
    max,
    unitOrCurrency,
    scale,
    tsv: tsvLines.join('\n'),
  };
}

export function SpreadsheetResult({
  workspace,
  datasetId,
  datasetRevision,
  preferredSheetName,
  result,
  block,
  lockEpoch = 0,
  pageSize: rawPageSize = MAX_SHEET_PAGE_ROWS,
  onSelectionChange,
  onAskSelection,
  onCopySelection,
}: SpreadsheetResultProps) {
  const pageSize = Math.min(MAX_SHEET_PAGE_ROWS, Math.max(1, Math.floor(rawPageSize)));
  const [page, setPage] = useState(1);
  const [requestedSheet, setRequestedSheet] = useState<string | undefined>(preferredSheetName);
  const [filterQuery, setFilterQuery] = useState('');
  const [selection, setSelection] = useState<CellRange | null>(null);
  const [loading, setLoading] = useState(false);
  const [unavailableError, setUnavailableError] = useState<string | null>(null);
  const scopeKey = `${datasetId ?? ''}:${datasetRevision ?? ''}:${lockEpoch}`;
  const [datasetPageEntry, setDatasetPageEntry] = useState<{
    scopeKey: string;
    value: DatasetPage;
  } | null>(null);
  const [workbookPageEntry, setWorkbookPageEntry] = useState<{
    scopeKey: string;
    value: WorkbookSheetPage;
  } | null>(null);
  const datasetPage = datasetPageEntry?.scopeKey === scopeKey ? datasetPageEntry.value : null;
  const workbookPage = workbookPageEntry?.scopeKey === scopeKey ? workbookPageEntry.value : null;

  const draggingRef = useRef(false);
  const cellMapRef = useRef<Map<string, HTMLTableCellElement>>(new Map());
  const activeFetchRef = useRef<AbortController | null>(null);
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;

  useEffect(() => {
    setPage(1);
    setRequestedSheet(preferredSheetName);
    setFilterQuery('');
    setSelection(null);
    setDatasetPageEntry(null);
    setWorkbookPageEntry(null);
    setUnavailableError(null);
  }, [workspace, datasetId, datasetRevision, preferredSheetName, lockEpoch]);

  useEffect(() => {
    const endDrag = () => {
      draggingRef.current = false;
    };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('mouseup', endDrag);
    return () => {
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
      window.removeEventListener('mouseup', endDrag);
    };
  }, []);

  const canReadDataset =
    Boolean(workspace && datasetId && datasetRevision !== undefined) &&
    typeof workspace?.readAttachmentDatasetPage === 'function';
  const canReadWorkbook =
    Boolean(workspace && datasetId && datasetRevision !== undefined) &&
    typeof workspace?.readAttachmentWorkbookSheetPage === 'function';

  useEffect(() => {
    activeFetchRef.current?.abort();
    activeFetchRef.current = null;

    if (!workspace || !datasetId || datasetRevision === undefined) {
      setLoading(false);
      return;
    }
    if (!canReadDataset && !canReadWorkbook) {
      setLoading(false);
      return;
    }

    const controller = new AbortController();
    activeFetchRef.current = controller;
    const offset = (page - 1) * pageSize;
    const preferWorkbook =
      Boolean(preferredSheetName || block?.kind === 'sheet') && canReadWorkbook;

    setLoading(true);
    setUnavailableError(null);

    void (async () => {
      try {
        if (preferWorkbook && workspace.readAttachmentWorkbookSheetPage) {
          try {
            const wbPage = await workspace.readAttachmentWorkbookSheetPage(
              datasetId,
              datasetRevision,
              requestedSheet,
              offset,
              pageSize,
              controller.signal,
            );
            if (controller.signal.aborted) return;
            setWorkbookPageEntry({ scopeKey, value: wbPage });
            setDatasetPageEntry(null);
            setLoading(false);
            return;
          } catch (wbErr) {
            if (controller.signal.aborted) return;
            const wbMsg = wbErr instanceof Error ? wbErr.message : '';
            if (wbMsg === 'STALE_OPERATION' || !canReadDataset || Boolean(preferredSheetName)) {
              throw wbErr;
            }
          }
        }

        if (canReadDataset && workspace.readAttachmentDatasetPage) {
          const dsPage = await workspace.readAttachmentDatasetPage(
            datasetId,
            datasetRevision,
            offset,
            pageSize,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          if (dsPage) {
            setDatasetPageEntry({ scopeKey, value: dsPage });
            setWorkbookPageEntry(null);
            setLoading(false);
            return;
          }
        }

        if (canReadWorkbook && workspace.readAttachmentWorkbookSheetPage) {
          const wbPage = await workspace.readAttachmentWorkbookSheetPage(
            datasetId,
            datasetRevision,
            requestedSheet,
            offset,
            pageSize,
            controller.signal,
          );
          if (controller.signal.aborted) return;
          setWorkbookPageEntry({ scopeKey, value: wbPage });
          setDatasetPageEntry(null);
          setLoading(false);
          return;
        }

        if (!controller.signal.aborted) {
          setDatasetPageEntry(null);
          setWorkbookPageEntry(null);
          setLoading(false);
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        const message = err instanceof Error ? err.message : '';
        if (message === 'STALE_OPERATION' || message === 'POLICY_DENIED') {
          setDatasetPageEntry(null);
          setWorkbookPageEntry(null);
          setUnavailableError('Dataset unavailable or revision changed.');
        } else {
          // MODEL_UNAVAILABLE or unsupported attachment falls back cleanly to result/block grid
          setDatasetPageEntry(null);
          setWorkbookPageEntry(null);
        }
        setLoading(false);
      }
    })();

    return () => {
      controller.abort();
      if (activeFetchRef.current === controller) {
        activeFetchRef.current = null;
      }
    };
  }, [
    workspace,
    datasetId,
    datasetRevision,
    canReadDataset,
    canReadWorkbook,
    preferredSheetName,
    block?.kind,
    requestedSheet,
    page,
    pageSize,
    lockEpoch,
    scopeKey,
  ]);

  const gridModel = useMemo<SheetGridModel | null>(() => {
    if (unavailableError) return null;
    if (workbookPage) {
      return {
        mode: 'workbook',
        columns: workbookPage.columns,
        rows: workbookPage.rows.map(row => ({
          rowNumber: row.rowNumber,
          cells: row.cells,
          formulaCached: row.formulaCached,
        })),
        totalRows: workbookPage.totalRows,
        page,
        pageSize,
        partial: false,
        dateSystem: workbookPage.dateSystem,
        cachedFormulas: workbookPage.cachedFormulas,
        cachedFormulasNotice: workbookPage.cachedFormulasNotice,
        sheetNames: workbookPage.sheetNames,
        activeSheetName: workbookPage.sheetName,
      };
    }
    if (datasetPage) {
      return {
        mode: 'dataset',
        columns: datasetPage.manifest.columns.map(col => ({
          id: col.id,
          label: boundHeaderLabel(col.label),
          type: col.type,
          scale: col.scale,
          unit: col.unit,
          currency: col.currency,
        })),
        rows: datasetPage.rows.map(row => ({
          rowNumber: row.row,
          cells: row.cells,
        })),
        totalRows: datasetPage.totalRows,
        page,
        pageSize,
        partial: datasetPage.manifest.partial,
        dateSystem: datasetPage.manifest.worksheet?.dateSystem,
        cachedFormulas: datasetPage.manifest.worksheet?.cachedFormulas ?? false,
        activeSheetName: datasetPage.manifest.worksheet?.name,
      };
    }
    if (result) {
      return modelFromResult(result, page, pageSize);
    }
    if (block) {
      return modelFromBlock(block, page, pageSize);
    }
    return null;
  }, [unavailableError, workbookPage, datasetPage, result, block, page, pageSize]);

  const trimmedQuery = filterQuery.trim().toLowerCase();
  const visibleRows = useMemo(() => {
    if (!gridModel) return [];
    if (!trimmedQuery) return gridModel.rows;
    return gridModel.rows.filter(row =>
      row.cells.some(cell => cell !== null && String(cell).toLowerCase().includes(trimmedQuery)),
    );
  }, [gridModel, trimmedQuery]);

  const selectionSummary = useMemo(
    () => (gridModel ? computeSelectionSummary(selection, visibleRows, gridModel.columns) : null),
    [selection, visibleRows, gridModel],
  );

  useEffect(() => {
    onSelectionChangeRef.current?.(selectionSummary);
  }, [selectionSummary]);

  if (unavailableError) {
    return <UiBanner tone="warning" message={unavailableError} />;
  }

  if (loading && !gridModel) {
    return (
      <div role="status" className="vl-sheet-status">
        <UiStatusPill tone="neutral" pending label="Loading bounded sheet page…" />
      </div>
    );
  }

  if (!gridModel) {
    return (
      <UiBanner
        tone="warning"
        message="Structured sheet data is unavailable for this artifact."
      />
    );
  }

  const totalPages = Math.max(1, Math.ceil(gridModel.totalRows / gridModel.pageSize));
  const safePage = Math.min(page, totalPages);

  function isCellSelected(rIdx: number, cIdx: number): boolean {
    if (!selection) return false;
    const minRow = Math.min(selection.anchorRow, selection.focusRow);
    const maxRow = Math.max(selection.anchorRow, selection.focusRow);
    const minCol = Math.min(selection.anchorCol, selection.focusCol);
    const maxCol = Math.max(selection.anchorCol, selection.focusCol);
    return rIdx >= minRow && rIdx <= maxRow && cIdx >= minCol && cIdx <= maxCol;
  }

  function handleCellKeyDown(event: KeyboardEvent<HTMLTableCellElement>, rIdx: number, cIdx: number) {
    if (!gridModel) return;
    let nextRow = rIdx;
    let nextCol = cIdx;
    switch (event.key) {
      case 'ArrowUp':
        nextRow = Math.max(0, rIdx - 1);
        break;
      case 'ArrowDown':
        nextRow = Math.min(visibleRows.length - 1, rIdx + 1);
        break;
      case 'ArrowLeft':
        nextCol = Math.max(0, cIdx - 1);
        break;
      case 'ArrowRight':
        nextCol = Math.min(gridModel.columns.length - 1, cIdx + 1);
        break;
      case 'Escape':
        if (selection) {
          event.preventDefault();
          event.stopPropagation();
          setSelection(null);
        }
        return;
      default:
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === 'c' &&
          selectionSummary &&
          onCopySelection
        ) {
          event.preventDefault();
          void onCopySelection(selectionSummary);
        }
        return;
    }

    event.preventDefault();
    setSelection(prev => {
      const anchorRow = event.shiftKey && prev ? prev.anchorRow : nextRow;
      const anchorCol = event.shiftKey && prev ? prev.anchorCol : nextCol;
      return {
        anchorRow,
        anchorCol,
        focusRow: nextRow,
        focusCol: nextCol,
      };
    });
    const nextEl = cellMapRef.current.get(`${nextRow}:${nextCol}`);
    nextEl?.focus();
  }

  return (
    <div className="vl-sheet" data-sheet-mode={gridModel.mode}>
      <div className="vl-sheet__toolbar">
        <UiSearchInput
          label="Filter rows"
          value={filterQuery}
          placeholder="Filter current page…"
          fieldClassName="vl-sheet__filter"
          onValueChange={value => {
            setFilterQuery(value);
            setSelection(null);
          }}
          onClear={() => {
            setFilterQuery('');
            setSelection(null);
          }}
        />
        <div className="vl-sheet__badges">
          {gridModel.partial && (
            <UiStatusPill tone="warning" icon="warning" label="Partial dataset" />
          )}
          {gridModel.dateSystem && (
            <UiStatusPill
              tone="neutral"
              icon="info"
              label={`${gridModel.dateSystem} date system`}
            />
          )}
          {gridModel.cachedFormulas && (
            <UiStatusPill
              tone="warning"
              icon="info"
              label={
                gridModel.cachedFormulasNotice ??
                'Cached formula values shown as stored; formulas are not executed.'
              }
            />
          )}
          {trimmedQuery.length > 0 && (
            <div role="status" className="vl-sheet__filter-status">
              <UiStatusPill
                tone="warning"
                icon="warning"
                label={`View filter: showing ${visibleRows.length} of ${gridModel.totalRows} rows — computed totals unchanged`}
              />
            </div>
          )}
        </div>
      </div>

      <div className="vl-sheet__viewport" role="region" aria-label="Spreadsheet grid viewport">
        <table
          className="vl-sheet__table"
          role="grid"
          aria-label={
            gridModel.activeSheetName
              ? `Spreadsheet ${gridModel.activeSheetName}`
              : 'Spreadsheet explorer'
          }
        >
          <thead>
            <tr>
              <th scope="col" className="vl-sheet__corner">
                #
              </th>
              {gridModel.columns.map((col, colIdx) => (
                <th
                  key={col.id}
                  scope="col"
                  className={
                    isNumericColumn(col)
                      ? 'vl-sheet__col-header vl-sheet__col-header--numeric'
                      : 'vl-sheet__col-header'
                  }
                >
                  <span className="vl-sheet__coord vl-tabular">
                    {columnCoordinate(colIdx + 1)}
                  </span>
                  <span className="vl-sheet__col-label">{boundHeaderLabel(col.label)}</span>
                  <span className="vl-sheet__col-type">{columnTypeBadge(col)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td
                  colSpan={Math.max(1, gridModel.columns.length + 1)}
                  className="vl-sheet__empty-row"
                >
                  No rows match the current filter.
                </td>
              </tr>
            ) : (
              visibleRows.map((row, rowIdx) => (
                <tr key={row.rowNumber}>
                  <th scope="row" className="vl-sheet__row-num vl-tabular">
                    {row.rowNumber}
                  </th>
                  {gridModel.columns.map((col, colIdx) => {
                    const cellValue = row.cells[colIdx] ?? null;
                    const selected = isCellSelected(rowIdx, colIdx);
                    const isFocusCell =
                      selection?.focusRow === rowIdx && selection?.focusCol === colIdx;
                    const cached = row.formulaCached?.[colIdx] === true;
                    const numeric = isNumericColumn(col);

                    return (
                      <td
                        key={`${row.rowNumber}:${col.id}`}
                        ref={node => {
                          const key = `${rowIdx}:${colIdx}`;
                          if (node) cellMapRef.current.set(key, node);
                          else cellMapRef.current.delete(key);
                        }}
                        role="gridcell"
                        aria-selected={selected ? 'true' : 'false'}
                        data-sheet-row={rowIdx}
                        data-sheet-col={colIdx}
                        tabIndex={isFocusCell || (!selection && rowIdx === 0 && colIdx === 0) ? 0 : -1}
                        className={[
                          'vl-sheet__cell',
                          numeric ? 'vl-sheet__cell--numeric vl-tabular' : '',
                          selected ? 'vl-sheet__cell--selected' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                        onMouseDown={event => {
                          if (event.button !== 0 || draggingRef.current) return;
                          draggingRef.current = true;
                          setSelection({
                            anchorRow: rowIdx,
                            anchorCol: colIdx,
                            focusRow: rowIdx,
                            focusCol: colIdx,
                          });
                        }}
                        onPointerDown={event => {
                          if (event.button !== 0 || draggingRef.current) return;
                          draggingRef.current = true;
                          setSelection({
                            anchorRow: rowIdx,
                            anchorCol: colIdx,
                            focusRow: rowIdx,
                            focusCol: colIdx,
                          });
                        }}
                        onMouseEnter={() => {
                          if (!draggingRef.current) return;
                          setSelection(prev =>
                            prev
                              ? { ...prev, focusRow: rowIdx, focusCol: colIdx }
                              : {
                                  anchorRow: rowIdx,
                                  anchorCol: colIdx,
                                  focusRow: rowIdx,
                                  focusCol: colIdx,
                                },
                          );
                        }}
                        onPointerEnter={() => {
                          if (!draggingRef.current) return;
                          setSelection(prev =>
                            prev
                              ? { ...prev, focusRow: rowIdx, focusCol: colIdx }
                              : {
                                  anchorRow: rowIdx,
                                  anchorCol: colIdx,
                                  focusRow: rowIdx,
                                  focusCol: colIdx,
                                },
                          );
                        }}
                        onKeyDown={event => handleCellKeyDown(event, rowIdx, colIdx)}
                      >
                        {cellValue === null ? (
                          <span className="vl-cell-null" aria-label="null">
                            NULL
                          </span>
                        ) : cellValue === '' ? (
                          <span className="vl-sheet__empty-cell" aria-label="empty">
                            &quot;&quot;
                          </span>
                        ) : (
                          <span>{String(cellValue)}</span>
                        )}
                        {cached && (
                          <span className="vl-sheet__cached-tag" title="Cached formula value">
                            cached
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {gridModel.sheetNames && gridModel.sheetNames.length > 0 && (
        <div className="vl-sheet__sheets">
          <UiTabs
            variant="segmented"
            label="Workbook sheets"
            activeId={gridModel.activeSheetName ?? gridModel.sheetNames[0]!}
            onSelect={nextSheet => {
              setRequestedSheet(nextSheet);
              setPage(1);
              setFilterQuery('');
              setSelection(null);
            }}
            tabs={gridModel.sheetNames.map(name => ({
              id: name,
              label: name,
            }))}
          />
        </div>
      )}

      <div className="vl-sheet__footer">
        <div className="vl-sheet__pager" role="navigation" aria-label="Sheet pagination">
          <UiButton
            variant="outline"
            disabled={safePage <= 1 || loading}
            onClick={() => {
              setSelection(null);
              setPage(p => Math.max(1, p - 1));
            }}
          >
            Previous
          </UiButton>
          <span className="vl-text-meta vl-tabular">
            Page {safePage} of {totalPages}
          </span>
          <UiButton
            variant="outline"
            disabled={safePage >= totalPages || loading}
            onClick={() => {
              setSelection(null);
              setPage(p => Math.min(totalPages, p + 1));
            }}
          >
            Next
          </UiButton>
        </div>

        <div
          role="region"
          aria-label="Selection summary"
          aria-live="polite"
          className="vl-sheet__summary-bar"
        >
          {selectionSummary ? (
            <>
              <span className="vl-tabular">
                Selected: {selectionSummary.selectedCount} cells · Non-null:{' '}
                {selectionSummary.nonNullCount}
              </span>
              {selectionSummary.sum !== null &&
                selectionSummary.min !== null &&
                selectionSummary.max !== null && (
                  <span className="vl-tabular vl-sheet__summary-math">
                    Sum: {selectionSummary.sum}
                    {selectionSummary.unitOrCurrency ? ` ${selectionSummary.unitOrCurrency}` : ''} ·
                    Min: {selectionSummary.min}
                    {selectionSummary.unitOrCurrency ? ` ${selectionSummary.unitOrCurrency}` : ''} ·
                    Max: {selectionSummary.max}
                    {selectionSummary.unitOrCurrency ? ` ${selectionSummary.unitOrCurrency}` : ''}
                  </span>
                )}
              {onCopySelection && (
                <UiButton
                  variant="ghost"
                  icon="copy"
                  iconSize={16}
                  onClick={() => onCopySelection(selectionSummary)}
                >
                  Copy selection (TSV)
                </UiButton>
              )}
              {onAskSelection && (
                <UiButton
                  variant="outline"
                  icon="chat"
                  iconSize={16}
                  onClick={() => onAskSelection(selectionSummary)}
                >
                  Ask about selection
                </UiButton>
              )}
            </>
          ) : (
            <span className="vl-text-meta">
              Select cells (drag or Shift+Arrow) to inspect exact totals.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
