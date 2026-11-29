import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { DatasetColumn, DatasetManifest } from '../core/knowledge/dataset';
import type { DatasetOptions } from '../core/knowledge/analytics-client';
import type { AnalyticsQuery } from '../core/tools/analytics-query';
import type { AnalyticsResult } from '../core/tools/analytics-result';
import type { CsvHeader } from '../core/knowledge/attachment-workspace';
import { CsvAnalysis } from './CsvAnalysis';
import type { AnalyticsExportOutcome } from './AnalyticsChart';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiSelect, UiTextInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './analytics.css';

type Choice = Omit<DatasetColumn, 'id' | 'label'>;

export interface CsvAttachmentPanelProps {
  workspace: LocalWorkspace;
  id: string;
  revision: number;
  kind?: 'document' | 'dataset' | string | undefined;
  mime?: string | null | undefined;
}

const COLUMN_TYPES: ReadonlyArray<Choice['type']> = [
  'string',
  'integer',
  'decimal',
  'boolean',
  'date',
  'timestamp',
];

const DELIMITER_OPTIONS: ReadonlyArray<{
  value: DatasetOptions['delimiter'];
  label: string;
}> = [
  { value: ',', label: 'Comma' },
  { value: ';', label: 'Semicolon' },
  { value: '\t', label: 'Tab' },
];

const defaultColumn = (): Choice => ({
  type: 'string',
  scale: 0,
  unit: null,
  currency: null,
});

function delimiterName(delimiter: DatasetOptions['delimiter']): string {
  if (delimiter === ';') return 'Semicolon';
  if (delimiter === '\t') return 'Tab';
  return 'Comma';
}

export function CsvAttachmentPanel({
  workspace,
  id,
  revision,
  kind = 'document',
  mime = 'text/csv',
}: CsvAttachmentPanelProps) {
  const [delimiter, setDelimiter] = useState<DatasetOptions['delimiter']>(',');
  const [header, setHeader] = useState<CsvHeader | null>(null);
  const [columns, setColumns] = useState<Choice[]>([]);
  const [preview, setPreview] = useState<DatasetManifest | null>(null);
  const [manifest, setManifest] = useState<DatasetManifest | null>(null);
  const [result, setResult] = useState<AnalyticsResult | undefined>();
  const [question, setQuestion] = useState('');
  const [planned, setPlanned] = useState<AnalyticsQuery | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [exportReview, setExportReview] = useState<{
    filename: string;
    csv: string;
    bytes: number;
    revision: number;
    resolve: (accepted: boolean) => void;
  } | null>(null);
  const active = useRef<AbortController | null>(null);
  const exportReviewRef = useRef<((accepted: boolean) => void) | null>(null);
  const localExportSessionRef = useRef(false);
  const [exportSessionActive, setExportSessionActive] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    exportReviewRef.current?.(false);
    exportReviewRef.current = null;
    if (localExportSessionRef.current) {
      localExportSessionRef.current = false;
      setExportSessionActive(false);
      void workspace.endExportSession?.().catch(() => {});
    }
    setExportReview(null);
    setDelimiter(',');
    setHeader(null);
    setColumns([]);
    setPreview(null);
    setManifest(null);
    setResult(undefined);
    setQuestion('');
    setPlanned(null);
    setStatus('');
    setBusy(false);
    if (workspace.attachmentAvailable('analytics')) {
      void workspace
        .loadAttachmentDataset(id, revision, controller.signal)
        .then(loaded => {
          if (!controller.signal.aborted) setManifest(loaded);
        })
        .catch(() => {});
    }
    return () => {
      controller.abort();
      active.current?.abort();
      active.current = null;
      exportReviewRef.current?.(false);
      exportReviewRef.current = null;
      if (localExportSessionRef.current) {
        localExportSessionRef.current = false;
        void workspace.endExportSession?.().catch(() => {});
      }
    };
  }, [workspace, id, revision]);

  async function run(
    task: (signal: AbortSignal) => Promise<void>,
    doneMessage = '',
  ) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setStatus('');
    try {
      await task(controller.signal);
      if (!controller.signal.aborted && doneMessage) {
        setStatus(doneMessage);
      }
    } catch {
      if (!controller.signal.aborted) {
        setStatus('Invalid data, unavailable engine or stale source.');
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  if (!workspace.attachmentAvailable('analytics')) {
    return (
      <section aria-label="CSV import and analysis" className="vl-analytics-panel">
        <UiBanner
          tone="warning"
          title="Local CSV analytics unavailable"
          message="Local CSV analytics is unavailable until the isolated engine is verified."
        />
      </section>
    );
  }

  const updateColumn = (index: number, update: Partial<Choice>) => {
    setPreview(null);
    setColumns(old =>
      old.map((col, pos) => (pos === index ? { ...col, ...update } : col)),
    );
  };

  const hasInvalidScale = columns.some(
    col =>
      col.type === 'decimal' &&
      (!Number.isInteger(col.scale) || col.scale < 0 || col.scale > 18),
  );
  const hasInvalidCurrency = columns.some(
    col =>
      (col.type === 'integer' || col.type === 'decimal') &&
      col.currency !== null &&
      !/^[A-Z]{3}$/.test(col.currency),
  );

  const canInspectCsvDirectly = kind === 'document' && mime === 'text/csv';
  const isWorkbookMime = mime?.endsWith('spreadsheetml.sheet') ?? false;
  const exportDeniedHint = !workspace.onlineAllowed
    ? "Device Only is active; authorize a local export session (below) and set the record's Allowed transfer to Eligible for reviewed public cloud requests to permit CSV export."
    : "Ensure the record's Allowed transfer (and any ancestor policy) is set to Eligible for reviewed public cloud requests to permit CSV export.";

  return (
    <section aria-label="CSV import and analysis" className="vl-analytics-panel">
      {!manifest && !canInspectCsvDirectly && (
        <UiBanner
          tone="info"
          title="No confirmed dataset available yet"
          message={
            isWorkbookMime
              ? "Use 'Inspect Office document' below to choose a worksheet and confirm its column schema before running deterministic analytics."
              : 'Inspect and confirm the worksheet or CSV schema in Knowledge before running deterministic analytics.'
          }
        />
      )}
      {!manifest && canInspectCsvDirectly && (
        <div className="vl-card vl-analytics-card">
          <ol className="vl-analytics-steps" aria-label="CSV import steps">
            <li>
              <UiStatusPill
                label="1. Delimiter & Inspect CSV"
                tone={header ? 'privacy' : 'neutral'}
                icon="table"
              />
            </li>
            <li>
              <UiStatusPill
                label="2. Column types & scale"
                tone={preview ? 'privacy' : 'neutral'}
                icon="shield"
              />
            </li>
            <li>
              <UiStatusPill
                label="3. Confirm immutable dataset"
                tone="neutral"
                icon="check"
              />
            </li>
          </ol>

          <div className="vl-analytics-step-row">
            <UiSelect
              label="Delimiter"
              disabled={busy}
              value={delimiter}
              options={DELIMITER_OPTIONS}
              onChange={event => {
                setDelimiter(event.target.value as DatasetOptions['delimiter']);
                setHeader(null);
                setColumns([]);
                setPreview(null);
                setStatus('');
              }}
            />
            <UiButton
              variant="secondary"
              icon="table"
              disabled={busy}
              busy={busy && !header}
              onClick={() =>
                void run(async signal => {
                  const inspected = await workspace.inspectAttachmentCsv(
                    id,
                    revision,
                    delimiter,
                    signal,
                  );
                  if (!signal.aborted) {
                    setHeader(inspected);
                    setColumns(inspected.header.map(defaultColumn));
                    setPreview(null);
                  }
                })
              }
            >
              Inspect CSV
            </UiButton>
          </div>

          {header && (
            <div className="vl-analytics-card">
              <UiBanner
                tone={header.rejected.length > 0 ? 'warning' : 'info'}
                message={`${header.rows} rows; ${header.rejected.length} ragged rows. Choose explicit types; unconfirmed columns remain strings.`}
              />

              {header.rejected.length > 0 && (
                <details className="vl-analytics-details">
                  <summary className="vl-analytics-details__summary">
                    Ragged CSV row numbers ({header.rejected.length})
                  </summary>
                  <pre className="vl-analytics-pre vl-tabular">
                    {header.rejected.join(', ')}
                  </pre>
                </details>
              )}

              <fieldset className="vl-analytics-fieldset" disabled={busy}>
                <legend className="vl-analytics-legend">
                  Explicit column types, scale (0–18) and optional currency
                </legend>
                <div className="vl-analytics-columns">
                  {header.header.map((label, index) => {
                    const col = columns[index] ?? defaultColumn();
                    const invalidScale =
                      col.type === 'decimal' &&
                      (!Number.isInteger(col.scale) ||
                        col.scale < 0 ||
                        col.scale > 18);
                    const invalidCurrency =
                      (col.type === 'integer' || col.type === 'decimal') &&
                      col.currency !== null &&
                      !/^[A-Z]{3}$/.test(col.currency);
                    return (
                      <fieldset
                        key={index}
                        className="vl-analytics-col-card"
                        disabled={busy}
                      >
                        <legend className="vl-analytics-col-card__head">
                          <span className="vl-analytics-col-card__name">
                            {label || 'Unnamed column'}
                          </span>
                          <span className="vl-analytics-col-card__id">
                            {' '}(c{index + 1})
                          </span>
                        </legend>

                        <UiSelect
                          label="Type"
                          value={col.type}
                          onChange={event => {
                            const type = event.target.value as Choice['type'];
                            updateColumn(index, {
                              ...defaultColumn(),
                              type,
                              currency:
                                type === 'integer' || type === 'decimal'
                                  ? col.currency
                                  : null,
                            });
                          }}
                        >
                          {COLUMN_TYPES.map(typeName => (
                            <option key={typeName} value={typeName}>
                              {typeName}
                            </option>
                          ))}
                        </UiSelect>

                        {col.type === 'decimal' && (
                          <UiTextInput
                            label="Decimal scale"
                            type="number"
                            min={0}
                            max={18}
                            step={1}
                            value={String(col.scale)}
                            error={
                              invalidScale
                                ? 'Scale must be an integer between 0 and 18.'
                                : undefined
                            }
                            onChange={event => {
                              const nextScale =
                                event.target.value.trim() === ''
                                  ? Number.NaN
                                  : Number(event.target.value);
                              updateColumn(index, { scale: nextScale });
                            }}
                          />
                        )}

                        {(col.type === 'integer' || col.type === 'decimal') && (
                          <UiTextInput
                            label="Currency (optional ISO code)"
                            maxLength={3}
                            helperText="Optional 3-letter ISO code (e.g. USD)."
                            error={
                              invalidCurrency
                                ? 'Currency must be empty or a 3-letter uppercase ISO code (e.g. USD).'
                                : undefined
                            }
                            value={col.currency ?? ''}
                            onChange={event =>
                              updateColumn(index, {
                                currency: event.target.value.toUpperCase() || null,
                              })
                            }
                          />
                        )}
                      </fieldset>
                    );
                  })}
                </div>

                <div className="vl-analytics-actions">
                  <UiButton
                    variant="secondary"
                    icon="check"
                    disabled={busy || hasInvalidScale || hasInvalidCurrency}
                    busy={busy && !preview}
                    onClick={() =>
                      void run(async signal => {
                        const nextPreview = await workspace.previewAttachmentCsv(
                          id,
                          revision,
                          {
                            columns,
                            timezone: 'UTC',
                            delimiter,
                            confirmPartial: true,
                          },
                          signal,
                        );
                        if (!signal.aborted) setPreview(nextPreview);
                      })
                    }
                  >
                    Validate typed rows
                  </UiButton>
                </div>
              </fieldset>
            </div>
          )}

          {preview && (
            <div className="vl-analytics-card">
              <p className="vl-text-meta vl-tabular">
                {preview.rowCount} accepted; {preview.rejected.length} rejected.
              </p>

              {preview.partial && (
                <>
                  <UiBanner
                    tone="warning"
                    message={`Partial dataset preview: ${preview.rejected.length} row(s) rejected and excluded on confirmation.`}
                  />
                  <details className="vl-analytics-details">
                    <summary className="vl-analytics-details__summary">
                      Rejected row numbers
                    </summary>
                    <pre className="vl-analytics-pre vl-tabular">
                      {preview.rejected.join(', ')}
                    </pre>
                  </details>
                </>
              )}

              <div className="vl-analytics-actions">
                <UiButton
                  variant="primary"
                  icon="check"
                  disabled={busy}
                  busy={busy}
                  onClick={() => {
                    if (
                      preview.partial &&
                      !window.confirm(
                        'Explicitly accept the rejected rows being excluded?',
                      )
                    ) {
                      setStatus(
                        'Dataset confirmation cancelled — rejected rows were not confirmed.',
                      );
                      return;
                    }
                    void run(
                      async signal => {
                        const confirmedManifest =
                          await workspace.confirmAttachmentCsv(
                            preview,
                            true,
                            signal,
                          );
                        if (!signal.aborted) {
                          setManifest(confirmedManifest);
                          setPreview(null);
                        }
                      },
                      'Immutable dataset confirmed locally.',
                    );
                  }}
                >
                  Confirm immutable dataset
                </UiButton>
              </div>
            </div>
          )}
        </div>
      )}

      {manifest && (
        <section
          aria-label="Dataset manifest summary"
          className="vl-card vl-analytics-card"
        >
          <div className="vl-analytics-card__header">
            <h3 className="vl-heading-card">Dataset manifest</h3>
            <div className="vl-analytics-badges">
              <UiStatusPill
                label={`${manifest.rowCount} typed rows`}
                tone="privacy"
                icon="table"
                className="vl-tabular"
              />
              <UiStatusPill
                label={`${manifest.columns.length} ${manifest.columns.length === 1 ? 'column' : 'columns'}`}
                tone="neutral"
                icon="info"
                className="vl-tabular"
              />
              <UiStatusPill
                label={`${delimiterName(manifest.delimiter)} · ${manifest.timezone}`}
                tone="neutral"
                icon="shield"
              />
              {manifest.partial && (
                <UiStatusPill
                  label={`${manifest.rejected.length} rejected`}
                  tone="warning"
                  icon="warning"
                  className="vl-tabular"
                />
              )}
            </div>
          </div>

          <ul
            className="vl-analytics-manifest__cols"
            aria-label="Dataset columns"
          >
            {manifest.columns.map(col => (
              <li key={col.id} className="vl-analytics-col-tag">
                <span>{col.label || col.id}</span>
                <span className="vl-analytics-col-tag__type">
                  {col.type}
                  {col.type === 'decimal' ? `(${col.scale})` : ''}
                  {col.currency ? ` · ${col.currency}` : ''}
                </span>
              </li>
            ))}
          </ul>

          {manifest.partial && (
            <>
              <UiBanner
                tone="warning"
                message={`Partial import: ${manifest.rejected.length} row(s) were rejected and excluded from this dataset.`}
              />
              <details className="vl-analytics-details">
                <summary className="vl-analytics-details__summary">
                  Rejected row numbers ({manifest.rejected.length})
                </summary>
                <pre className="vl-analytics-pre vl-tabular">
                  {manifest.rejected.join(', ')}
                </pre>
              </details>
            </>
          )}
        </section>
      )}

      {manifest && workspace.attachmentPlannerAvailable && (
        <fieldset className="vl-card vl-analytics-planner" disabled={busy}>
          <legend className="vl-analytics-legend">Ask the on-device model</legend>
          <div className="vl-analytics-badges">
            <UiStatusPill
              label="Schema only — rows stay local"
              tone="privacy"
              icon="shield"
            />
          </div>

          <UiTextInput
            label="Analysis question"
            value={question}
            maxLength={4000}
            helperText="Only column names and types are sent to the on-device model."
            onChange={event => {
              setQuestion(event.target.value);
              setPlanned(null);
            }}
          />

          <div className="vl-analytics-actions">
            <UiButton
              variant="secondary"
              icon="chat"
              disabled={busy || !question.trim()}
              busy={busy && !planned}
              onClick={() =>
                void run(async signal => {
                  const query = await workspace.planAttachmentCsv(
                    manifest,
                    question,
                    signal,
                  );
                  if (!signal.aborted) setPlanned(query);
                })
              }
            >
              Propose local query
            </UiButton>
          </div>

          {planned && (
            <div className="vl-analytics-planner__preview">
              <UiBanner
                tone="info"
                message="Review the proposed AnalyticsQuery JSON before executing it locally."
              />
              <pre className="vl-analytics-pre">
                {JSON.stringify(planned, null, 2)}
              </pre>
              <div className="vl-analytics-actions">
                <UiButton
                  variant="primary"
                  icon="check"
                  disabled={busy}
                  busy={busy}
                  onClick={() =>
                    void run(async signal => {
                      setResult(undefined);
                      const answer = await workspace.queryAttachmentCsv(
                        manifest,
                        planned,
                        signal,
                      );
                      if (!signal.aborted) {
                        setResult(answer);
                        setPlanned(null);
                      }
                    })
                  }
                >
                  Run reviewed query locally
                </UiButton>
                <UiButton
                  variant="outline"
                  disabled={busy}
                  onClick={() => setPlanned(null)}
                >
                  Discard query
                </UiButton>
              </div>
            </div>
          )}
        </fieldset>
      )}

      {manifest && (
        <div className="vl-analytics-session-bar">
          {!workspace.onlineAllowed && typeof workspace.beginExportSession === 'function' ? (
            <UiButton
              variant="outline"
              icon="lock"
              disabled={busy}
              onClick={() =>
                void run(async signal => {
                  const prevQuery = result?.query;
                  await workspace.beginExportSession!(true);
                  localExportSessionRef.current = true;
                  setExportSessionActive(true);
                  if (prevQuery && !signal.aborted) {
                    const refreshed = await workspace.queryAttachmentCsv(manifest, prevQuery, signal);
                    if (!signal.aborted) setResult(refreshed);
                  }
                }, 'Export session active for this tab. Confirm CSV export after calculating.')
              }
            >
              Authorize CSV export session
            </UiButton>
          ) : exportSessionActive && typeof workspace.endExportSession === 'function' ? (
            <UiButton
              variant="outline"
              icon="shield"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  localExportSessionRef.current = false;
                  setExportSessionActive(false);
                  await workspace.endExportSession!();
                  setResult(undefined);
                }, 'Export session closed and Device Only restored.')
              }
            >
              End export session
            </UiButton>
          ) : null}
        </div>
      )}

      {manifest && (
        <CsvAnalysis
          manifest={manifest}
          {...(result ? { result } : {})}
          busy={busy}
          exportDeniedHint={exportDeniedHint}
          onQuery={query =>
            void run(async signal => {
              setResult(undefined);
              const answer = await workspace.queryAttachmentCsv(
                manifest,
                query,
                signal,
              );
              if (!signal.aborted) setResult(answer);
            })
          }
          onExport={
            typeof workspace.exportAttachmentCsv === 'function'
              ? async (targetResult, exportSignal): Promise<AnalyticsExportOutcome> => {
                  const outcome = await workspace.exportAttachmentCsv(
                    targetResult,
                    review =>
                      new Promise<boolean>(resolve => {
                        if (exportSignal.aborted) {
                          resolve(false);
                          return;
                        }
                        const onAbort = () => {
                          if (exportReviewRef.current === finish) {
                            exportReviewRef.current = null;
                          }
                          setExportReview(prev =>
                            prev?.resolve === finish ? null : prev,
                          );
                          resolve(false);
                        };
                        const finish = (accepted: boolean) => {
                          exportSignal.removeEventListener('abort', onAbort);
                          if (exportReviewRef.current === finish) {
                            exportReviewRef.current = null;
                          }
                          setExportReview(null);
                          resolve(accepted);
                        };
                        exportSignal.addEventListener('abort', onAbort, {
                          once: true,
                        });
                        exportReviewRef.current = finish;
                        setExportReview({
                          filename: review.filename,
                          csv: review.csv,
                          bytes: review.bytes,
                          revision: review.source.revision,
                          resolve: finish,
                        });
                      }),
                    exportSignal,
                  );
                  return outcome.status;
                }
              : undefined
          }
        />
      )}

      {exportReview && (
        <UiDialog
          open
          title="Confirm authorized CSV export"
          description={`Review exact formula-neutral CSV (${exportReview.filename}, ${exportReview.bytes} bytes, rev ${exportReview.revision}) before local export.`}
          onClose={() => exportReview.resolve(false)}
          footer={
            <>
              <UiButton
                variant="outline"
                onClick={() => exportReview.resolve(false)}
              >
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

      {busy && (
        <div className="vl-analytics-actions">
          <UiButton
            variant="outline"
            icon="stop"
            onClick={() => {
              active.current?.abort();
              active.current = null;
              setBusy(false);
              setStatus('Cancelled.');
            }}
          >
            Cancel
          </UiButton>
        </div>
      )}

      <p role="status" aria-live="polite" className="vl-analytics-status">
        {status}
      </p>
    </section>
  );
}
