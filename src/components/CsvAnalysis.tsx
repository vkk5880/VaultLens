import { useEffect, useId, useState } from 'react';
import type { DatasetManifest } from '../core/knowledge/dataset';
import type { AnalyticsQuery } from '../core/tools/analytics-query';
import type { AnalyticsResult } from '../core/tools/analytics-result';
import { AnalyticsChart } from './AnalyticsChart';
import type { AnalyticsExportOutcome, ChartKind } from './AnalyticsChart';
import './ui-controls.css';
import './analytics.css';

export interface CsvAnalysisProps {
  manifest: DatasetManifest;
  result?: AnalyticsResult | undefined;
  busy: boolean;
  onQuery: (query: AnalyticsQuery) => void;
  onExport?:
    | ((result: AnalyticsResult, signal: AbortSignal) => Promise<AnalyticsExportOutcome>)
    | undefined;
  exportDeniedHint?: string | undefined;
}

type OperationKind = 'countRows' | 'countNonNull' | 'sum' | 'avg' | 'min' | 'max';

const OPERATION_OPTIONS: ReadonlyArray<{ value: OperationKind; label: string }> = [
  { value: 'countRows', label: 'Count rows' },
  { value: 'countNonNull', label: 'Count non-null values' },
  { value: 'sum', label: 'Sum' },
  { value: 'avg', label: 'Average' },
  { value: 'min', label: 'Minimum' },
  { value: 'max', label: 'Maximum' },
];

const VIEW_OPTIONS: ReadonlyArray<{ value: ChartKind; label: string }> = [
  { value: 'bar', label: 'Bar chart' },
  { value: 'line', label: 'Line chart' },
  { value: 'scatter', label: 'Scatter plot' },
  { value: 'table', label: 'Exact table' },
];

const canonical = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(canonical)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([key, item]) => [key, canonical(item)]),
        )
      : value;

const sameManifest = (a: DatasetManifest, b: DatasetManifest) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export function CsvAnalysis({
  manifest,
  result,
  busy,
  onQuery,
  onExport,
  exportDeniedHint,
}: CsvAnalysisProps) {
  const baseId = useId();
  const [column, setColumn] = useState(manifest.columns[0]?.id ?? '');
  const [operation, setOperation] = useState<OperationKind>('countRows');
  const [group, setGroup] = useState('');
  const [kind, setKind] = useState<ChartKind>('bar');

  useEffect(() => {
    if (!manifest.columns.some(c => c.id === column)) {
      setColumn(manifest.columns[0]?.id ?? '');
    }
    if (group && !manifest.columns.some(c => c.id === group)) {
      setGroup('');
    }
  }, [manifest, column, group]);

  const selectedCol = manifest.columns.find(c => c.id === column);
  const nonNumericForSumAvg =
    (operation === 'sum' || operation === 'avg') &&
    (!selectedCol || !['integer', 'decimal'].includes(selectedCol.type));
  const missingColumn = operation !== 'countRows' && !selectedCol;
  const invalid = missingColumn || nonNumericForSumAvg;
  const invalidHint = nonNumericForSumAvg
    ? 'Sum and Average require an integer or decimal column.'
    : missingColumn
      ? 'Select a column for this calculation.'
      : null;

  const current =
    result && sameManifest(result.manifest, manifest) ? result : undefined;

  const opId = `${baseId}-op`;
  const colId = `${baseId}-col`;
  const groupId = `${baseId}-group`;
  const viewId = `${baseId}-view`;

  return (
    <section aria-label="Local CSV analysis" className="vl-analytics-panel">
      <div className="vl-card vl-analytics-builder">
        <div className="vl-analytics-card__header">
          <h3 className="vl-heading-card">Calculation builder</h3>
          <div className="vl-analytics-badges">
            <span className="vl-pill vl-pill--privacy vl-tabular">
              {manifest.rowCount} typed rows
            </span>
            {manifest.partial && (
              <span className="vl-pill vl-pill--warning vl-tabular">
                {manifest.rejected.length} rejected
              </span>
            )}
          </div>
        </div>

        <form
          className="vl-analytics-builder__form"
          onSubmit={event => {
            event.preventDefault();
            if (busy || invalid) return;
            onQuery({
              version: 1,
              datasetId: manifest.source.id,
              revision: manifest.source.revision,
              filters: [],
              groups: group ? [group] : [],
              aggregates: [
                operation === 'countRows'
                  ? { op: operation }
                  : { op: operation, column },
              ],
              order: [],
              limit: 50,
            });
          }}
        >
          <div className="vl-analytics-builder__grid">
            <div className="vl-field">
              <label htmlFor={opId} className="vl-field__label">
                Operation
              </label>
              <div className="vl-select-wrap">
                <select
                  id={opId}
                  className="vl-field__control vl-select"
                  value={operation}
                  onChange={event =>
                    setOperation(event.target.value as OperationKind)
                  }
                >
                  {OPERATION_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <span
                  className="vl-select__chevron vl-analytics-chevron"
                  aria-hidden="true"
                />
              </div>
            </div>

            <div className="vl-field">
              <label htmlFor={colId} className="vl-field__label">
                Column
              </label>
              <div className="vl-select-wrap">
                <select
                  id={colId}
                  className="vl-field__control vl-select"
                  value={column}
                  disabled={operation === 'countRows'}
                  onChange={event => setColumn(event.target.value)}
                >
                  {manifest.columns.map(col => (
                    <option key={col.id} value={col.id}>
                      {`${col.label || col.id} (${col.type}${col.currency ? ` · ${col.currency}` : ''})`}
                    </option>
                  ))}
                </select>
                <span
                  className="vl-select__chevron vl-analytics-chevron"
                  aria-hidden="true"
                />
              </div>
            </div>

            <div className="vl-field">
              <label htmlFor={groupId} className="vl-field__label">
                Group by
              </label>
              <div className="vl-select-wrap">
                <select
                  id={groupId}
                  className="vl-field__control vl-select"
                  value={group}
                  onChange={event => setGroup(event.target.value)}
                >
                  <option value="">None</option>
                  {manifest.columns.map(col => (
                    <option key={col.id} value={col.id}>
                      {col.label || col.id}
                    </option>
                  ))}
                </select>
                <span
                  className="vl-select__chevron vl-analytics-chevron"
                  aria-hidden="true"
                />
              </div>
            </div>

            <div className="vl-field">
              <label htmlFor={viewId} className="vl-field__label">
                View
              </label>
              <div className="vl-select-wrap">
                <select
                  id={viewId}
                  className="vl-field__control vl-select"
                  value={kind}
                  onChange={event => setKind(event.target.value as ChartKind)}
                >
                  {VIEW_OPTIONS.map(opt => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <span
                  className="vl-select__chevron vl-analytics-chevron"
                  aria-hidden="true"
                />
              </div>
            </div>
          </div>

          {invalidHint && (
            <p className="vl-analytics-builder__hint" role="note">
              {invalidHint}
            </p>
          )}

          <div className="vl-analytics-builder__footer">
            <button
              type="submit"
              disabled={busy || invalid}
              aria-busy={busy ? 'true' : undefined}
              className="vl-btn vl-btn--primary"
            >
              {busy ? <span className="vl-spinner" aria-hidden="true" /> : null}
              <span>{busy ? 'Computing…' : 'Calculate locally'}</span>
            </button>
          </div>
        </form>
      </div>

      {current && (
        <AnalyticsChart
          result={current}
          kind={kind}
          {...(onExport ? { onExport } : {})}
          {...(exportDeniedHint ? { exportDeniedHint } : {})}
        />
      )}
    </section>
  );
}
