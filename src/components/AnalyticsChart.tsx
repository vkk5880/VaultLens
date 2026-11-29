import { useState } from 'react';
import type { AnalyticsResult } from '../core/tools/analytics-result';
import { prepareAnalyticsCsv, resultHeaders } from '../core/tools/analytics-export';
import './ui-controls.css';
import './analytics.css';

export type ChartKind = 'bar' | 'line' | 'scatter' | 'table';

export interface AnalyticsChartProps {
  result: AnalyticsResult;
  kind?: ChartKind | undefined;
  aggregate?: number | undefined;
}

function safePlot(value: string | null) {
  if (value === null || !/^-?\d+(?:\.\d+)?$/.test(value)) return null;
  const numeric = Number(value);
  const digits = value.replace(/[-.]/g, '').replace(/^0+/, '');
  return Number.isFinite(numeric) &&
    digits.length <= 15 &&
    Math.abs(numeric) <= Number.MAX_SAFE_INTEGER
    ? numeric
    : null;
}

function boundLabel(value: string, max = 256) {
  return value.length <= max ? value : value.slice(0, max - 1) + '…';
}

/** The table always preserves exact result strings; visuals never supply authoritative values. */
export function AnalyticsChart({
  result,
  kind = 'bar',
  aggregate = 0,
}: AnalyticsChartProps) {
  const [exportStatus, setExportStatus] = useState('');
  const headers = resultHeaders(result);
  const rows = result.rows;
  const selected = result.query.aggregates[aggregate];
  const col =
    selected && 'column' in selected
      ? result.manifest.columns.find(c => c.id === selected.column)
      : undefined;
  const unitMeta = [
    col?.currency,
    col?.unit,
    col && col.type === 'decimal' ? 'scale ' + col.scale : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const seriesLabel = boundLabel(
    headers[result.query.groups.length + aggregate] ?? 'aggregate',
  );
  const points = rows.map((row, index) => ({
    x: index,
    y: safePlot(row.aggregates[aggregate]?.value ?? null),
  }));
  const valid =
    kind !== 'table' &&
    rows.length > 0 &&
    rows.length <= 50 &&
    points.every(point => point.y !== null);
  const values = points.map(point => point.y ?? 0);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const step = 600 / Math.max(1, rows.length);
  const y = (value: number) => 176 - ((value - min) / span) * 148;
  const x = (index: number) => 20 + step * (index + 0.5);

  function isNumericColumn(colIndex: number): boolean {
    if (colIndex >= result.query.groups.length) return true;
    const groupId = result.query.groups[colIndex];
    const groupCol = result.manifest.columns.find(c => c.id === groupId);
    return groupCol?.type === 'integer' || groupCol?.type === 'decimal';
  }

  function exportCsv() {
    if (
      !window.confirm(
        'Export these exact analytics results to a local formula-neutral CSV file? Nothing leaves this device.',
      )
    ) {
      setExportStatus('CSV export cancelled — no file was created.');
      return;
    }
    try {
      const csv = prepareAnalyticsCsv(result, true);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement('a');
        link.href = url;
        link.download = 'analytics-rev-' + result.manifest.source.revision + '.csv';
        link.rel = 'noopener';
        document.body.appendChild(link);
        link.click();
        link.remove();
        setExportStatus('Formula-neutral CSV exported locally.');
      } finally {
        window.setTimeout(() => {
          if (typeof URL.revokeObjectURL === 'function') {
            URL.revokeObjectURL(url);
          }
        }, 0);
      }
    } catch {
      setExportStatus('CSV export unavailable or exceeds local export limits.');
    }
  }

  return (
    <section
      aria-label="Analytics results"
      className="vl-card vl-analytics-result"
    >
      <div className="vl-analytics-result__header">
        <p className="vl-analytics-result__summary vl-tabular">
          {result.filteredRows} matching rows · {result.groupCount} groups · rev{' '}
          {result.manifest.source.revision} · {result.query.filters.length}{' '}
          {result.query.filters.length === 1 ? 'filter' : 'filters'}
          {unitMeta ? ' · ' + unitMeta : ''}
          {result.truncated ? ' · truncated result' : ''}
          {result.manifest.partial ? ' · partial import' : ''}
        </p>
        <div className="vl-analytics-badges">
          <span className="vl-pill vl-pill--privacy">Exact Computed</span>
          {result.truncated && (
            <span className="vl-pill vl-pill--warning">truncated result</span>
          )}
          {result.manifest.partial && (
            <span className="vl-pill vl-pill--warning">partial import</span>
          )}
        </div>
      </div>

      {valid && (
        <figure className="vl-analytics-chart-figure">
          <svg
            className="vl-analytics-chart-svg"
            viewBox="0 0 640 220"
            role="img"
            aria-label={kind + ' chart of ' + seriesLabel + '; exact values in table'}
          >
            <line
              x1="20"
              x2="620"
              y1="28"
              y2="28"
              stroke="var(--color-border)"
              strokeDasharray="3 4"
            />
            <line
              x1="20"
              x2="620"
              y1={y(0)}
              y2={y(0)}
              stroke="var(--color-border-strong)"
              strokeWidth={1}
            />
            {kind === 'bar' &&
              values.map((value, index) => (
                <rect
                  key={index}
                  x={x(index) - step * 0.3}
                  y={Math.min(y(0), y(value))}
                  width={step * 0.6}
                  height={Math.max(1, Math.abs(y(value) - y(0)))}
                  rx={3}
                  fill="var(--color-primary)"
                />
              ))}
            {kind === 'line' && (
              <polyline
                points={values
                  .map((value, index) => x(index) + ',' + y(value))
                  .join(' ')}
                fill="none"
                stroke="var(--color-primary)"
                strokeWidth={2.5}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
            {kind !== 'bar' &&
              values.map((value, index) => (
                <circle
                  key={index}
                  cx={x(index)}
                  cy={y(value)}
                  r="4"
                  fill="var(--color-primary)"
                  stroke="var(--color-surface)"
                  strokeWidth={1.5}
                />
              ))}
            <text
              x="20"
              y="206"
              fontSize="11"
              fill="var(--color-muted)"
            >
              {boundLabel(
                'Result row order · ' + seriesLabel + ' · visual approximation',
              )}
            </text>
          </svg>
        </figure>
      )}

      {!valid && kind !== 'table' && (
        <p className="vl-analytics-chart-fallback" role="note">
          Chart unavailable for these values. Use the exact result table.
        </p>
      )}

      <div className="vl-analytics-table-wrap">
        <table className="vl-analytics-table">
          <caption>Exact aggregate results</caption>
          <thead>
            <tr>
              {headers.map((header, index) => (
                <th
                  scope="col"
                  key={index}
                  className={
                    isNumericColumn(index) ? 'vl-analytics-cell--num' : undefined
                  }
                >
                  {boundLabel(header)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {[...row.groups, ...row.aggregates.map(agg => agg.value)].map(
                  (cell, cellIndex) => (
                    <td
                      key={cellIndex}
                      className={
                        isNumericColumn(cellIndex)
                          ? 'vl-analytics-cell--num vl-tabular'
                          : undefined
                      }
                    >
                      {cell === null ? (
                        <span className="vl-analytics-cell--null">—</span>
                      ) : (
                        cell
                      )}
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="vl-analytics-result__footer">
        <button type="button" className="vl-btn vl-btn--outline" onClick={exportCsv}>
          Export formula-neutral CSV
        </button>
        <p role="status" aria-live="polite" className="vl-analytics-status">
          {exportStatus}
        </p>
      </div>
    </section>
  );
}
