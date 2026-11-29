import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type {
  DatasetColumn,
  DatasetManifest,
} from '../core/knowledge/dataset';
import type { OfficePreview } from '../core/knowledge/optional-attachment';
import type { AnalyticsResult } from '../core/tools/analytics-result';
import { CsvAnalysis } from './CsvAnalysis';
import type { AnalyticsExportOutcome } from './AnalyticsChart';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiSelect, UiTextInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './attachments.css';

type ColumnChoice = Omit<DatasetColumn, 'id' | 'label'>;
export type WorkbookPreview = Extract<OfficePreview, { kind: 'xlsx' }>;

export interface WorkbookDatasetPanelProps {
  workspace: LocalWorkspace;
  id: string;
  revision: number;
  workbook: WorkbookPreview;
}

const COLUMN_TYPES: ReadonlyArray<ColumnChoice['type']> = [
  'string',
  'integer',
  'decimal',
  'boolean',
  'date',
  'timestamp',
];

function defaultColumnChoice(): ColumnChoice {
  return {
    type: 'string',
    scale: 0,
    unit: null,
    currency: null,
  };
}

export function WorkbookDatasetPanel({
  workspace,
  id,
  revision,
  workbook,
}: WorkbookDatasetPanelProps) {
  const [sheet, setSheet] = useState('');
  const [columns, setColumns] = useState<ColumnChoice[]>([]);
  const [dateConfirmed, setDateConfirmed] = useState(false);
  const [cache, setCache] = useState(false);
  const [preview, setPreview] = useState<DatasetManifest | null>(null);
  const [manifest, setManifest] = useState<DatasetManifest | null>(null);
  const [result, setResult] = useState<AnalyticsResult | undefined>();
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
    setSheet('');
    setColumns([]);
    setDateConfirmed(false);
    setCache(false);
    setPreview(null);
    setManifest(null);
    setResult(undefined);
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
    doneMessage: string,
    task: (signal: AbortSignal) => Promise<void>,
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
        setStatus('Worksheet operation denied, invalid or stale.');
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
      <UiBanner
        tone="warning"
        message="Worksheet analytics requires verified local analytics."
      />
    );
  }

  const selected = workbook.sheets.find(item => item.name === sheet);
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
  const exportDeniedHint = !workspace.onlineAllowed
    ? "Device Only is active; authorize a local export session (below) and set the record's Allowed transfer to Eligible for reviewed public cloud requests to permit CSV export."
    : "Ensure the record's Allowed transfer (and any ancestor policy) is set to Eligible for reviewed public cloud requests to permit CSV export.";

  return (
    <section
      aria-label="Typed worksheet import"
      className="vl-workbook-panel"
    >
      {!manifest && (
        <>
          <ol className="vl-workbook-steps">
            <li>
              <UiStatusPill
                label="1. Worksheet"
                tone={selected ? 'privacy' : 'neutral'}
                icon="table"
              />
            </li>
            <li>
              <UiStatusPill
                label="2. Column schema & date rules"
                tone={selected && dateConfirmed ? 'privacy' : 'neutral'}
                icon="shield"
              />
            </li>
            <li>
              <UiStatusPill
                label="3. Immutable dataset"
                tone={preview ? 'privacy' : 'neutral'}
                icon="check"
              />
            </li>
          </ol>

          <UiSelect
            label="Worksheet"
            value={sheet}
            disabled={busy}
            onChange={event => {
              const name = event.target.value;
              const found = workbook.sheets.find(item => item.name === name);
              const width =
                found?.cells.reduce((max, cell) => Math.max(max, cell.column), 0) ??
                0;
              setSheet(name);
              setColumns(
                Array.from({ length: width }, () => defaultColumnChoice()),
              );
              setPreview(null);
              setDateConfirmed(false);
              setCache(false);
              setStatus('');
            }}
          >
            <option value="">Select one worksheet</option>
            {workbook.sheets.map(item => (
              <option key={item.name} value={item.name}>
                {item.name}
              </option>
            ))}
          </UiSelect>

          {selected && (
            <fieldset className="vl-workbook-fieldset" disabled={busy}>
              <legend className="vl-workbook-legend">
                Explicit types (first physical row is the header)
              </legend>

              <div className="vl-workbook-columns">
                {columns.map((col, idx) => {
                  const rawHeader = selected.cells.find(
                    cell => cell.row === 1 && cell.column === idx + 1,
                  )?.value;
                  const headerLabel =
                    rawHeader && rawHeader.trim().length > 0
                      ? rawHeader.slice(0, 256)
                      : `Column ${idx + 1}`;
                  return (
                    <div key={idx} className="vl-workbook-col-card">
                      <div className="vl-workbook-col-card__head vl-tabular">
                        <span>c{idx + 1}</span>
                        <span>Row 1 header</span>
                      </div>
                      <UiSelect
                        label={headerLabel}
                        value={col.type}
                        onChange={event => {
                          const nextType =
                            event.target.value as ColumnChoice['type'];
                          setPreview(null);
                          setColumns(prev =>
                            prev.map((item, pos) =>
                              pos === idx
                                ? {
                                    ...defaultColumnChoice(),
                                    type: nextType,
                                    currency:
                                      nextType === 'integer' ||
                                      nextType === 'decimal'
                                        ? item.currency
                                        : null,
                                  }
                                : item,
                            ),
                          );
                        }}
                      >
                        {COLUMN_TYPES.map(kind => (
                          <option key={kind} value={kind}>
                            {kind}
                          </option>
                        ))}
                      </UiSelect>

                      {col.type === 'decimal' ? (
                        <UiTextInput
                          label="Scale"
                          type="number"
                          min={0}
                          max={18}
                          step={1}
                          value={String(col.scale)}
                          error={
                            !Number.isInteger(col.scale) ||
                            col.scale < 0 ||
                            col.scale > 18
                              ? 'Scale must be an integer between 0 and 18.'
                              : undefined
                          }
                          onChange={event => {
                            const parsed =
                              event.target.value.trim() === ''
                                ? Number.NaN
                                : Number(event.target.value);
                            setPreview(null);
                            setColumns(prev =>
                              prev.map((item, pos) =>
                                pos === idx ? { ...item, scale: parsed } : item,
                              ),
                            );
                          }}
                        />
                      ) : null}
                        {(col.type === 'integer' || col.type === 'decimal') && (
                          <UiTextInput
                            label="Currency (optional ISO code)"
                            maxLength={3}
                            helperText="Optional 3-letter ISO code (e.g. USD)."
                            error={
                              col.currency !== null &&
                              !/^[A-Z]{3}$/.test(col.currency)
                                ? 'Currency must be empty or a 3-letter uppercase ISO code (e.g. USD).'
                                : undefined
                            }
                            value={col.currency ?? ''}
                            onChange={event => {
                              const nextCurrency =
                                event.target.value.toUpperCase() || null;
                              setPreview(null);
                              setColumns(prev =>
                                prev.map((item, pos) =>
                                  pos === idx
                                    ? { ...item, currency: nextCurrency }
                                    : item,
                                ),
                              );
                            }}
                          />
                        )}
                      </div>
                  );
                })}
              </div>

              <div className="vl-workbook-checks">
                <label className="vl-workbook-check">
                  <input
                    type="checkbox"
                    checked={dateConfirmed}
                    onChange={event => {
                      setDateConfirmed(event.target.checked);
                      setPreview(null);
                    }}
                  />
                  <span>
                    Confirm {workbook.dateSystem} date system and UTC
                    interpretation
                  </span>
                </label>

                <label className="vl-workbook-check">
                  <input
                    type="checkbox"
                    checked={cache}
                    onChange={event => {
                      setCache(event.target.checked);
                      setPreview(null);
                    }}
                  />
                  <span>
                    Accept saved formula values; never recalculate formulas
                  </span>
                </label>
              </div>

              <div className="vl-attach-actions">
                <UiButton
                  variant="secondary"
                  icon="table"
                  disabled={
                    busy ||
                    !dateConfirmed ||
                    columns.length === 0 ||
                    hasInvalidScale ||
                    hasInvalidCurrency
                  }
                  busy={busy && !preview}
                  onClick={() =>
                    void run('Worksheet validated locally.', async signal => {
                      const nextPreview =
                        await workspace.previewWorkbookDataset(
                          id,
                          revision,
                          {
                            sheet,
                            columns,
                            dateSystem: workbook.dateSystem,
                            dateSystemConfirmed: true,
                            acceptFormulaCache: cache,
                            confirmPartial: true,
                          },
                          signal,
                        );
                      if (!signal.aborted) setPreview(nextPreview);
                    })
                  }
                >
                  Validate worksheet locally
                </UiButton>
              </div>
            </fieldset>
          )}

          {preview && (
            <div className="vl-attach-viewer">
              <p className="vl-attach-viewer__meta vl-tabular">
                {preview.rowCount} accepted; {preview.rejected.length} rejected.
              </p>

              {(preview.partial || preview.rejected.length > 0) && (
                <UiBanner
                  tone="warning"
                  message={`Partial worksheet validation: ${preview.rejected.length} physical row(s) rejected (${preview.rejected.slice(0, 40).join(', ')}${preview.rejected.length > 40 ? '…' : ''}).`}
                />
              )}

              <div className="vl-attach-actions">
                <UiButton
                  variant="primary"
                  icon="check"
                  disabled={busy}
                  busy={busy}
                  onClick={() => {
                    if (
                      preview.partial &&
                      !window.confirm(
                        'Confirm excluding rejected physical rows?',
                      )
                    ) {
                      setStatus(
                        'Worksheet dataset import cancelled — rejected rows were not confirmed.',
                      );
                      return;
                    }
                    void run(
                      'Immutable worksheet dataset confirmed locally.',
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
                    );
                  }}
                >
                  Confirm immutable worksheet dataset
                </UiButton>
              </div>
            </div>
          )}
        </>
      )}

      {manifest && (
        <div className="vl-attach-viewer">
          <div className="vl-attach-card__badges">
            <UiStatusPill
              label={`Selected worksheet: ${manifest.worksheet?.name ?? 'Worksheet'}`}
              tone="privacy"
              icon="table"
            />
            {manifest.worksheet ? (
              <UiStatusPill
                label={`${manifest.worksheet.dateSystem} date system · ${manifest.rowCount} rows`}
                tone="neutral"
                icon="info"
              />
            ) : null}
          </div>
          {!workspace.onlineAllowed && typeof workspace.beginExportSession === 'function' ? (
            <div className="vl-analytics-session-bar">
              <UiButton
                variant="outline"
                icon="lock"
                disabled={busy}
                onClick={() =>
                  void run('Export session active for this tab. Confirm CSV export after calculating.', async signal => {
                    const prevQuery = result?.query;
                    await workspace.beginExportSession!(true);
                    localExportSessionRef.current = true;
                    setExportSessionActive(true);
                    if (prevQuery && !signal.aborted) {
                      const refreshed = await workspace.queryAttachmentCsv(manifest, prevQuery, signal);
                      if (!signal.aborted) setResult(refreshed);
                    }
                  })
                }
              >
                Authorize CSV export session
              </UiButton>
            </div>
          ) : exportSessionActive && typeof workspace.endExportSession === 'function' ? (
            <div className="vl-analytics-session-bar">
              <UiButton
                variant="outline"
                icon="shield"
                disabled={busy}
                onClick={() =>
                  void run('Export session closed and Device Only restored.', async () => {
                    localExportSessionRef.current = false;
                    setExportSessionActive(false);
                    await workspace.endExportSession!();
                    setResult(undefined);
                  })
                }
              >
                End export session
              </UiButton>
            </div>
          ) : null}
          <CsvAnalysis
            manifest={manifest}
            {...(result ? { result } : {})}
            busy={busy}
            exportDeniedHint={exportDeniedHint}
            onQuery={query =>
              void run('', async signal => {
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
        </div>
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
        <div className="vl-attach-actions">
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

      <p role="status" aria-live="polite" className="vl-attach-status">
        {status}
      </p>
    </section>
  );
}
