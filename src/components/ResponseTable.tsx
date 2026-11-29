import { useEffect, useMemo, useState } from 'react';
import {
  MAX_INLINE_TABLE_ROWS,
  MAX_SHEET_PAGE_ROWS,
  type BoundResponseBlock,
  type ResponseColumn,
} from '../core/contracts/response-blocks';
import { resultHeaders } from '../core/tools/analytics-export';
import type { AnalyticsResult } from '../core/tools/analytics-result';
import { minorUnits } from '../core/tools/decimal';
import { UiButton, UiIcon } from './UiButton';
import { UiSearchInput, UiSelect } from './UiField';
import { UiStatusPill } from './UiStatus';
import './rich-response.css';

export type ResponseTableCell = string | boolean | null;
export type ResponseTableMode = 'inline' | 'workspace';
export type ResponseTableSortDirection = 'none' | 'ascending' | 'descending';

export interface ResponseTableProps {
  block?: Extract<BoundResponseBlock, { kind: 'table' }> | undefined;
  result?: AnalyticsResult | undefined;
  columns?: readonly ResponseColumn[] | undefined;
  rows?: readonly (readonly ResponseTableCell[])[] | undefined;
  totalRows?: number | undefined;
  mode?: ResponseTableMode | undefined;
  onExpand?: ((triggerEl: HTMLElement) => void) | undefined;
}

const WORKSPACE_PAGE_SIZES = [25, 50, 100] as const;

function boundHeaderLabel(value: string, max = 256): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function isNumericColumn(col: ResponseColumn): boolean {
  return col.type === 'integer' || col.type === 'decimal';
}

function fractionDigits(text: string): number {
  const dot = text.indexOf('.');
  return dot === -1 ? 0 : text.length - dot - 1;
}

function compareCells(
  a: ResponseTableCell | undefined,
  b: ResponseTableCell | undefined,
  col: ResponseColumn,
  direction: Exclude<ResponseTableSortDirection, 'none'>,
): number {
  const aNull = a === null || a === undefined;
  const bNull = b === null || b === undefined;
  if (aNull && bNull) return 0;
  // Nulls always sort last in both ascending and descending orders.
  if (aNull) return 1;
  if (bNull) return -1;

  let cmp = 0;
  if (isNumericColumn(col)) {
    const sa = String(a);
    const sb = String(b);
    const scale = Math.min(18, Math.max(col.scale, fractionDigits(sa), fractionDigits(sb)));
    try {
      const va = minorUnits(sa, scale);
      const vb = minorUnits(sb, scale);
      cmp = va < vb ? -1 : va > vb ? 1 : 0;
    } catch {
      cmp = sa.localeCompare(sb);
    }
  } else if (typeof a === 'boolean' && typeof b === 'boolean') {
    cmp = Number(a) - Number(b);
  } else {
    cmp = String(a).localeCompare(String(b));
  }

  return direction === 'ascending' ? cmp : -cmp;
}

function columnsFromAnalyticsResult(result: AnalyticsResult): ResponseColumn[] {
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
  const aggCols: ResponseColumn[] = result.query.aggregates.map((agg, index) => {
    const isCount = agg.op === 'countRows' || agg.op === 'countNonNull';
    const col =
      'column' in agg ? result.manifest.columns.find(item => item.id === agg.column) : undefined;
    const label = boundHeaderLabel(
      headers[result.query.groups.length + index] ?? `Aggregate ${index + 1}`,
    );
    return {
      id: `a${index + 1}`,
      label,
      type: isCount ? 'integer' : col?.type === 'integer' ? 'integer' : 'decimal',
      scale: isCount ? 0 : (col?.scale ?? 0),
      unit: isCount ? null : (col?.unit ?? null),
      currency: isCount ? null : (col?.currency ?? null),
    };
  });
  return [...groupCols, ...aggCols];
}

function columnMetaLabel(col: ResponseColumn): string {
  const parts: string[] = [];
  if (col.currency) parts.push(col.currency);
  else if (col.unit) parts.push(col.unit);
  if (col.type === 'decimal' && col.scale > 0) parts.push(`scale ${col.scale}`);
  return parts.join(' · ');
}

export function ResponseTable({
  block,
  result,
  columns: explicitColumns,
  rows: explicitRows,
  totalRows: explicitTotalRows,
  mode = 'inline',
  onExpand,
}: ResponseTableProps) {
  const [filterQuery, setFilterQuery] = useState('');
  const [sortState, setSortState] = useState<{
    colIndex: number;
    direction: Exclude<ResponseTableSortDirection, 'none'>;
  } | null>(null);
  const [pageSize, setPageSize] = useState<number>(25);
  const [page, setPage] = useState<number>(1);

  const columns = useMemo<readonly ResponseColumn[]>(() => {
    if (explicitColumns) return explicitColumns;
    if (block) return block.columns;
    if (result) return columnsFromAnalyticsResult(result);
    return [];
  }, [explicitColumns, block, result]);

  const sourceRows = useMemo<readonly (readonly ResponseTableCell[])[]>(() => {
    if (explicitRows) return explicitRows;
    if (block) return block.rows ?? block.previewRows;
    if (result) {
      return result.rows.map(row => [...row.groups, ...row.aggregates.map(agg => agg.value)]);
    }
    return [];
  }, [explicitRows, block, result]);

  const totalRowCount = useMemo(() => {
    if (explicitTotalRows !== undefined) return Math.max(sourceRows.length, explicitTotalRows);
    if (block) return Math.max(sourceRows.length, block.totalRows);
    if (result) return Math.max(sourceRows.length, Number(result.groupCount) || sourceRows.length);
    return sourceRows.length;
  }, [explicitTotalRows, block, result, sourceRows.length]);

  const sourceIdentity =
    block?.blockId ??
    (result
      ? `${result.manifest.source.id}:${result.manifest.source.revision}:${result.filteredRows}`
      : 'table');
  useEffect(() => {
    setPage(1);
    setSortState(null);
    setFilterQuery('');
  }, [sourceIdentity, mode]);

  const trimmedQuery = filterQuery.trim().toLowerCase();
  const filteredRows = useMemo(() => {
    if (!trimmedQuery) return sourceRows;
    return sourceRows.filter(row =>
      row.some(cell => cell !== null && String(cell).toLowerCase().includes(trimmedQuery)),
    );
  }, [sourceRows, trimmedQuery]);

  const sortedRows = useMemo(() => {
    if (!sortState) return filteredRows;
    const col = columns[sortState.colIndex];
    if (!col) return filteredRows;
    return [...filteredRows].sort((rowA, rowB) =>
      compareCells(rowA[sortState.colIndex], rowB[sortState.colIndex], col, sortState.direction),
    );
  }, [filteredRows, sortState, columns]);

  const effectivePageSize = Math.min(pageSize, MAX_SHEET_PAGE_ROWS);
  const totalPages =
    mode === 'workspace' ? Math.max(1, Math.ceil(sortedRows.length / effectivePageSize)) : 1;
  const safePage = Math.min(page, totalPages);

  const visibleRows = useMemo(() => {
    if (mode === 'inline') {
      return sortedRows.slice(0, MAX_INLINE_TABLE_ROWS);
    }
    const start = (safePage - 1) * effectivePageSize;
    return sortedRows.slice(start, start + effectivePageSize);
  }, [mode, sortedRows, safePage, effectivePageSize]);

  const hasOverflowRows =
    mode === 'inline' && (totalRowCount > visibleRows.length || sourceRows.length > MAX_INLINE_TABLE_ROWS);

  function toggleSort(colIndex: number) {
    setPage(1);
    setSortState(prev => {
      if (!prev || prev.colIndex !== colIndex) {
        return { colIndex, direction: 'ascending' };
      }
      if (prev.direction === 'ascending') {
        return { colIndex, direction: 'descending' };
      }
      return null;
    });
  }

  return (
    <div className="vl-response-table" data-mode={mode}>
      <div className="vl-response-table__toolbar">
        <UiSearchInput
          label="Filter rows"
          value={filterQuery}
          placeholder="Filter current view…"
          fieldClassName="vl-response-table__filter"
          onValueChange={value => {
            setFilterQuery(value);
            setPage(1);
          }}
          onClear={() => {
            setFilterQuery('');
            setPage(1);
          }}
        />
        {trimmedQuery.length > 0 && (
          <div role="status" className="vl-response-table__filter-status">
            <UiStatusPill
              tone="warning"
              icon="warning"
              label={`View filter: showing ${filteredRows.length} of ${totalRowCount} rows — computed totals unchanged`}
            />
          </div>
        )}
      </div>

      <div className="vl-response-table__scroll" style={{ overflowX: 'auto' }}>
        <table className="vl-response-table__table">
          <thead>
            <tr>
              {columns.map((col, colIndex) => {
                const sortDir: ResponseTableSortDirection =
                  sortState?.colIndex === colIndex ? sortState.direction : 'none';
                const meta = columnMetaLabel(col);
                const labelText = boundHeaderLabel(col.label);
                return (
                  <th
                    key={col.id}
                    scope="col"
                    aria-sort={sortDir}
                    className={
                      isNumericColumn(col)
                        ? 'vl-response-table__th vl-response-table__th--numeric'
                        : 'vl-response-table__th'
                    }
                  >
                    <button
                      type="button"
                      className="vl-table-sort-btn"
                      onClick={() => toggleSort(colIndex)}
                    >
                      <span className="vl-table-sort-btn__main">
                        <span>{labelText}</span>
                        <UiIcon
                          name="chevron"
                          size={14}
                          direction={
                            sortDir === 'ascending'
                              ? 'up'
                              : sortDir === 'descending'
                                ? 'down'
                                : 'right'
                          }
                        />
                      </span>
                      {meta ? <span className="vl-table-sort-btn__sub">{meta}</span> : null}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={Math.max(1, columns.length)} className="vl-response-table__empty">
                  No matching rows in the current view.
                </td>
              </tr>
            ) : (
              visibleRows.map((row, rIdx) => (
                <tr key={rIdx}>
                  {columns.map((col, cIdx) => {
                    const cell = row[cIdx];
                    const numeric = isNumericColumn(col);
                    return (
                      <td
                        key={col.id}
                        data-numeric={numeric ? 'true' : undefined}
                        className={
                          numeric
                            ? 'vl-response-table__td vl-table-cell--numeric vl-tabular'
                            : 'vl-response-table__td'
                        }
                      >
                        {cell === null || cell === undefined ? (
                          <span className="vl-cell-null" title="Null value">
                            NULL
                          </span>
                        ) : (
                          String(cell)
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

      {hasOverflowRows && (
        <div className="vl-response-table__footer">
          <span className="vl-text-meta vl-tabular">
            Showing {visibleRows.length} of {totalRowCount} rows inline
          </span>
          {onExpand && (
            <UiButton
              variant="outline"
              icon="expand"
              iconSize={16}
              onClick={event => onExpand(event.currentTarget)}
            >
              Open in Workspace ({totalRowCount} rows)
            </UiButton>
          )}
        </div>
      )}

      {mode === 'workspace' && sortedRows.length > 0 && (
        <div className="vl-response-table__pager">
          <UiSelect
            label="Rows per page"
            value={String(effectivePageSize)}
            fieldClassName="vl-response-table__page-size"
            options={WORKSPACE_PAGE_SIZES.map(size => ({
              value: String(size),
              label: `${size} rows`,
            }))}
            onChange={event => {
              const nextSize = Number(event.currentTarget.value);
              if (WORKSPACE_PAGE_SIZES.includes(nextSize as (typeof WORKSPACE_PAGE_SIZES)[number])) {
                setPageSize(nextSize);
                setPage(1);
              }
            }}
          />
          <div className="vl-response-table__pager-controls">
            <span className="vl-text-meta vl-tabular">
              Page {safePage} of {totalPages}
            </span>
            <UiButton
              variant="outline"
              disabled={safePage <= 1}
              onClick={() => setPage(p => Math.max(1, p - 1))}
            >
              Previous page
            </UiButton>
            <UiButton
              variant="outline"
              disabled={safePage >= totalPages}
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
            >
              Next page
            </UiButton>
          </div>
        </div>
      )}
    </div>
  );
}
