import { useEffect, useRef, useState } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { OfficePreview } from '../core/knowledge/optional-attachment';
import { formatAttachmentBytes } from './AttachmentPicker';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiStatusPill } from './UiStatus';
import { WorkbookDatasetPanel } from './WorkbookDatasetPanel';
import './attachments.css';

type OptionalMediaPreview = Awaited<
  ReturnType<LocalWorkspace['previewOptionalMedia']>
>;

export interface OptionalAttachmentPanelProps {
  workspace: LocalWorkspace;
  id: string;
  revision: number;
  mime: string;
  onChanged: () => Promise<void>;
}

export function OptionalAttachmentPanel({
  workspace,
  id,
  revision,
  mime,
  onChanged,
}: OptionalAttachmentPanelProps) {
  const office = mime.endsWith('wordprocessingml.document')
    ? 'docx'
    : mime.endsWith('spreadsheetml.sheet')
      ? 'xlsx'
      : null;
  const feature = office
    ? 'office'
    : mime === 'video/mp4'
      ? 'video'
      : mime === 'image/png' || mime === 'image/jpeg'
        ? 'ocr'
        : null;

  const [preview, setPreview] = useState<
    OfficePreview | OptionalMediaPreview | null
  >(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    setPreview(null);
    setStatus('');
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [workspace, id, revision, mime]);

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
      if (!controller.signal.aborted) {
        setStatus(doneMessage);
      }
    } catch {
      if (!controller.signal.aborted) {
        setStatus('Local optional processing denied, unavailable or invalid.');
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        if (!controller.signal.aborted) setBusy(false);
      }
    }
  }

  if (!feature || !workspace.attachmentAvailable(feature)) {
    return null;
  }

  const triggerLabel = office
    ? 'Inspect Office document'
    : feature === 'ocr'
      ? 'Extract text locally (OCR)'
      : 'Sample video locally';

  const featureBadgeLabel = office
    ? `Local ${office.toUpperCase()} inspector`
    : feature === 'ocr'
      ? 'Local OCR'
      : 'Local video sampler';

  return (
    <section
      aria-label="Optional local attachment processing"
      className="vl-card vl-attach-card vl-optional-panel"
    >
      <div className="vl-attach-card__header">
        <div className="vl-attach-card__badges">
          <UiStatusPill
            label={featureBadgeLabel}
            tone="privacy"
            icon="shield"
          />
        </div>
        <div className="vl-attach-actions">
          <UiButton
            variant="secondary"
            icon="document"
            disabled={busy}
            busy={busy}
            onClick={() =>
              void run('Optional preview ready.', async signal => {
                setPreview(null);
                const value = office
                  ? await workspace.previewOffice(id, revision, office, signal)
                  : await workspace.previewOptionalMedia(
                      id,
                      revision,
                      mime as 'image/png' | 'image/jpeg' | 'video/mp4',
                      signal,
                    );
                if (!signal.aborted) setPreview(value);
              })
            }
          >
            {triggerLabel}
          </UiButton>
          {(busy || preview !== null) && (
            <UiButton
              variant="outline"
              icon="stop"
              onClick={() => {
                active.current?.abort();
                active.current = null;
                setBusy(false);
                setPreview(null);
                setStatus('Cancelled.');
              }}
            >
              Cancel
            </UiButton>
          )}
        </div>
      </div>

      {preview && (preview.kind === 'docx' || preview.kind === 'ocr') && (
        <div className="vl-attach-viewer">
          {preview.kind === 'ocr' ? (
            <UiBanner
              tone="warning"
              message={`Uncertain OCR; confidence ${preview.confidence.toFixed(1)}%. Check every line before indexing.`}
            />
          ) : (
            <p className="vl-attach-viewer__meta vl-tabular">
              Extracted Word document text ({preview.text.length} characters)
            </p>
          )}
          <pre className="vl-attach-viewer__pre">{preview.text}</pre>
          <div className="vl-attach-actions">
            <UiButton
              variant="primary"
              icon="check"
              disabled={busy}
              busy={busy}
              onClick={() => {
                if (
                  !window.confirm(
                    'Confirm this extracted text for local indexing?',
                  )
                ) {
                  setStatus(
                    'Optional text import cancelled — extracted text was not indexed.',
                  );
                  return;
                }
                void run('Extracted text indexed locally.', async signal => {
                  await workspace.confirmOptionalAttachment(
                    id,
                    revision,
                    preview,
                    signal,
                  );
                  if (!signal.aborted) {
                    setPreview(null);
                    await onChanged();
                  }
                });
              }}
            >
              Confirm extracted text
            </UiButton>
          </div>
        </div>
      )}

      {preview?.kind === 'xlsx' && (
        <>
          <div className="vl-attach-card__badges">
            <UiStatusPill
              label={`Workbook date system: ${preview.dateSystem}`}
              tone="neutral"
              icon="table"
            />
            <UiStatusPill
              label="Formulas are not executed"
              tone="warning"
              icon="shield"
            />
          </div>

          <div className="vl-attach-pages">
            {preview.sheets.map(sheet => {
              const boundedCells = sheet.cells.slice(0, 100);
              return (
                <details key={sheet.name} className="vl-attach-page">
                  <summary className="vl-attach-page__summary">
                    <span>
                      {sheet.name} — {sheet.cells.length} cells
                    </span>
                    <span className="vl-text-meta vl-tabular">
                      Previewing {boundedCells.length} of {sheet.cells.length}
                    </span>
                  </summary>
                  <div className="vl-attach-table-wrap">
                    <table className="vl-attach-table">
                      <thead>
                        <tr>
                          <th scope="col">Row</th>
                          <th scope="col">Column</th>
                          <th scope="col">Value</th>
                          <th scope="col">Kind</th>
                        </tr>
                      </thead>
                      <tbody>
                        {boundedCells.map(cell => (
                          <tr key={`${cell.row}:${cell.column}`}>
                            <td className="vl-tabular">{cell.row}</td>
                            <td className="vl-tabular">{cell.column}</td>
                            <td>{cell.value?.slice(0, 512) ?? 'Missing'}</td>
                            <td>{cell.kind}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              );
            })}
          </div>

          <WorkbookDatasetPanel
            workspace={workspace}
            id={id}
            revision={revision}
            workbook={preview}
          />
        </>
      )}

      {preview?.kind === 'video' && (
        <div className="vl-attach-viewer">
          <UiBanner
            tone="info"
            message={`Partial samples only, no audio. Duration ${preview.duration.toFixed(1)} s.`}
          />
          <ul className="vl-attach-frames vl-tabular">
            {preview.frames.map(frame => (
              <li key={frame.timestamp} className="vl-attach-frame-row">
                <span>Frame at {frame.timestamp.toFixed(2)} s</span>
                <span className="vl-text-meta">
                  {formatAttachmentBytes(frame.bytes.length)} (
                  {frame.bytes.length} bytes)
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <p role="status" aria-live="polite" className="vl-attach-status">
        {status}
      </p>
    </section>
  );
}
