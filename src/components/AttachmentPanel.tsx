import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent, MouseEvent } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { IMAGE_LIMITS } from '../core/knowledge/attachment-policy';
import { IMPORT_BYTES } from '../core/knowledge/local-processing';
import { DOCX, XLSX } from '../core/knowledge/optional-attachment';
import type { TextMime } from '../core/knowledge/text-import';
import type { PdfPreview } from '../core/knowledge/pdf-import';
import { formatAttachmentBytes } from './AttachmentPicker';
import { CsvAttachmentPanel } from './CsvAttachmentPanel';
import { OptionalAttachmentPanel } from './OptionalAttachmentPanel';
import { UiButton, UiIcon } from './UiButton';
import type { UiIconName } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiTextInput } from './UiField';
import { UiChip, UiStatusPill } from './UiStatus';
import type { UiStatusTone } from './UiStatus';
import './attachments.css';

export interface AttachmentPanelProps {
  workspace: LocalWorkspace;
  record: NormalRecord;
  onChanged: () => Promise<void>;
}

export type AttachmentStage =
  | 'ready'
  | 'extracting'
  | 'preview'
  | 'confirming'
  | 'complete'
  | 'cancelled'
  | 'failed';

const STAGE_STEPS: ReadonlyArray<{ id: AttachmentStage; label: string }> = [
  { id: 'ready', label: 'Ready to inspect' },
  { id: 'extracting', label: 'Extracting locally' },
  { id: 'preview', label: 'Preview ready' },
  { id: 'confirming', label: 'Confirming import' },
  { id: 'complete', label: 'Complete' },
];

const STAGE_BADGES: Readonly<
  Record<
    AttachmentStage,
    { label: string; tone: UiStatusTone; icon: UiIconName; pending?: boolean }
  >
> = {
  ready: { label: 'Ready to inspect', tone: 'neutral', icon: 'document' },
  extracting: {
    label: 'Extracting locally',
    tone: 'warning',
    icon: 'refresh',
    pending: true,
  },
  preview: { label: 'Preview ready', tone: 'privacy', icon: 'eye' },
  confirming: {
    label: 'Confirming import',
    tone: 'warning',
    icon: 'refresh',
    pending: true,
  },
  complete: { label: 'Complete', tone: 'privacy', icon: 'check' },
  cancelled: { label: 'Cancelled', tone: 'warning', icon: 'stop' },
  failed: { label: 'Failed', tone: 'danger', icon: 'warning' },
};

const BASE_EXTENSION_MIMES: Readonly<Record<string, string>> = Object.freeze({
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
});

const TEXT_MIMES: ReadonlySet<string> = new Set([
  'text/plain',
  'text/markdown',
  'application/json',
]);

function validateLocalDocumentCandidate(
  file: File,
  gates: { officeAvailable: boolean; videoAvailable: boolean },
): { ok: true; mime: string } | { ok: false; message: string } {
  if (!file.name || file.name.length > 256) {
    return {
      ok: false,
      message: 'Filename must be between 1 and 256 characters.',
    };
  }
  const dot = file.name.lastIndexOf('.');
  const ext = dot > 0 ? file.name.slice(dot + 1).toLowerCase() : '';

  let expectedMime: string | undefined = BASE_EXTENSION_MIMES[ext];
  if (ext === 'docx' || ext === 'xlsx') {
    if (!gates.officeAvailable) {
      return {
        ok: false,
        message:
          'Office (.docx, .xlsx) import is unavailable on this device until local Office processing is verified.',
      };
    }
    expectedMime = ext === 'docx' ? DOCX : XLSX;
  } else if (ext === 'mp4') {
    if (!gates.videoAvailable) {
      return {
        ok: false,
        message:
          'Video (.mp4) import is unavailable on this device until local video sampling is verified.',
      };
    }
    expectedMime = 'video/mp4';
  }

  if (!expectedMime) {
    return {
      ok: false,
      message:
        'Unsupported file format. Choose a supported local document, dataset, or image file.',
    };
  }

  if (
    file.type &&
    file.type !== expectedMime &&
    !(expectedMime === 'text/csv' && file.type === 'application/vnd.ms-excel') &&
    !(expectedMime === 'text/markdown' && (file.type === 'text/plain' || file.type === 'text/x-markdown'))
  ) {
    return {
      ok: false,
      message: `Unsupported or mismatched MIME type (${file.type}) for .${ext} file.`,
    };
  }

  const maxBytes =
    expectedMime === 'image/jpeg' || expectedMime === 'image/png'
      ? Math.min(IMPORT_BYTES, IMAGE_LIMITS.bytes)
      : IMPORT_BYTES;

  if (file.size < 1) {
    return {
      ok: false,
      message: 'Empty (0 B) files cannot be imported.',
    };
  }
  if (file.size > maxBytes) {
    return {
      ok: false,
      message: `File exceeds the ${formatAttachmentBytes(maxBytes)} local import limit.`,
    };
  }

  return { ok: true, mime: expectedMime };
}

function validatePdfPageRange(startRaw: string, endRaw: string): {
  ok: true;
  start: number;
  end: number;
} | {
  ok: false;
  message: string;
} {
  const start = startRaw.trim() === '' ? Number.NaN : Number(startRaw);
  const end = endRaw.trim() === '' ? Number.NaN : Number(endRaw);
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 1 ||
    start > 100 ||
    end < 1 ||
    end > 100
  ) {
    return {
      ok: false,
      message: 'Choose whole PDF page numbers between 1 and 100.',
    };
  }
  if (start > end) {
    return {
      ok: false,
      message: 'First page must be less than or equal to Last page.',
    };
  }
  return { ok: true, start, end };
}

export function AttachmentPanel({
  workspace,
  record,
  onChanged,
}: AttachmentPanelProps) {
  const { id, revision } = record.metadata;
  const mime = record.payload.mime;
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<{
    file: File;
    mime: string;
  } | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [stage, setStage] = useState<AttachmentStage>('ready');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<
    Awaited<ReturnType<LocalWorkspace['previewAttachmentText']>> | null
  >(null);
  const [pdf, setPdf] = useState<PdfPreview | null>(null);
  const [startRaw, setStartRaw] = useState('1');
  const [endRaw, setEndRaw] = useState('1');
  const [prompt, setPrompt] = useState('');
  const [answer, setAnswer] = useState('');
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    setSelectedFile(null);
    setValidationError(null);
    setDragOver(false);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setStage('ready');
    setStatus('');
    setBusy(false);
    setText(null);
    setPdf(null);
    setStartRaw('1');
    setEndRaw('1');
    setPrompt('');
    setAnswer('');
    return () => {
      active.current?.abort();
      active.current = null;
      setBusy(false);
    };
  }, [workspace, id, revision]);

  type WorkOutcome =
    | 'completed'
    | { readonly kind: 'declined'; readonly message: string };

  async function work(
    activeStage: 'extracting' | 'confirming',
    doneStage: 'preview' | 'complete',
    task: (signal: AbortSignal) => Promise<WorkOutcome>,
  ) {
    if (active.current) return;
    const ctrl = new AbortController();
    active.current = ctrl;
    setBusy(true);
    setStage(activeStage);
    setStatus('');
    try {
      const outcome = await task(ctrl.signal);
      if (!ctrl.signal.aborted) {
        if (outcome !== 'completed') {
          setStage('cancelled');
          setStatus(outcome.message);
        } else {
          setStage(doneStage);
          setStatus(
            doneStage === 'preview'
              ? 'Local preview ready.'
              : 'Local operation complete.',
          );
        }
      }
    } catch {
      if (!ctrl.signal.aborted) {
        setStage('failed');
        setStatus('Operation unavailable, invalid or record changed.');
      }
    } finally {
      if (active.current === ctrl) {
        active.current = null;
      }
      setBusy(false);
    }
  }

  function handleCancel() {
    active.current?.abort();
    active.current = null;
    setBusy(false);
    setText(null);
    setPdf(null);
    setAnswer('');
    setSelectedFile(null);
    setValidationError(null);
    setStage('cancelled');
    setStatus('Cancelled.');
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  const isSpreadsheetAttachment =
    mime === 'text/csv' || (mime?.endsWith('spreadsheetml.sheet') ?? false);

  if (!workspace.attachmentAvailable('original')) {
    return (
      <>
        <UiBanner
          tone="warning"
          message="Attachment processing requires verified local runtime readiness."
        />
        {isSpreadsheetAttachment && workspace.attachmentAvailable('analytics') ? (
          <CsvAttachmentPanel
            workspace={workspace}
            id={id}
            revision={revision}
            kind="document"
            mime={mime}
          />
        ) : null}
      </>
    );
  }

  const officeAvailable = workspace.attachmentAvailable('office');
  const videoAvailable = workspace.attachmentAvailable('video');
  const pdfAvailable = workspace.attachmentAvailable('pdf');
  const imageAvailable = workspace.attachmentAvailable('image');

  const acceptedExtensions = [
    '.txt',
    '.md',
    '.json',
    '.csv',
    '.pdf',
    '.jpg',
    '.jpeg',
    '.png',
    ...(officeAvailable ? ['.docx', '.xlsx'] : []),
    ...(videoAvailable ? ['.mp4'] : []),
  ];

  const pdfRange = validatePdfPageRange(startRaw, endRaw);
  const canCancel =
    busy ||
    text !== null ||
    pdf !== null ||
    answer !== '' ||
    selectedFile !== null;
  const stageBadge = STAGE_BADGES[stage];

  function resetFileInput() {
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  function clearSelectedFile() {
    setSelectedFile(null);
    setValidationError(null);
    resetFileInput();
  }

  function processCandidate(candidate: File | undefined) {
    resetFileInput();
    if (!candidate || busy) return;
    const check = validateLocalDocumentCandidate(candidate, {
      officeAvailable,
      videoAvailable,
    });
    if (!check.ok) {
      setSelectedFile(null);
      setValidationError(check.message);
      return;
    }
    setValidationError(null);
    setSelectedFile({ file: candidate, mime: check.mime });
    setStage('ready');
  }

  function handleBrowse(event: ChangeEvent<HTMLInputElement>) {
    processCandidate(event.currentTarget.files?.[0]);
  }

  function handleDragEnter(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (!busy) setDragOver(true);
  }

  function handleDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) {
      event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
    }
    if (!busy) setDragOver(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    const related = event.relatedTarget;
    if (related instanceof Node && event.currentTarget.contains(related)) {
      return;
    }
    setDragOver(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    if (busy) return;
    processCandidate(event.dataTransfer?.files?.[0]);
  }

  function handleDropzoneClick(event: MouseEvent<HTMLDivElement>) {
    if (busy) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('label, input, button, a')) return;
    fileInputRef.current?.click();
  }

  return (
    <section aria-label="Document attachments" className="vl-attach-panel">
      {(mime !== null || busy || stage !== 'ready') && (
        <div
          className="vl-attach-lifecycle"
          aria-label="Attachment processing status"
        >
          <div className="vl-attach-lifecycle__main">
            <UiStatusPill
              label={stageBadge.label}
              tone={stageBadge.tone}
              icon={stageBadge.icon}
              pending={stageBadge.pending}
            />
            <ol className="vl-attach-lifecycle__steps">
              {STAGE_STEPS.map((step, index) => (
                <li
                  key={step.id}
                  className="vl-attach-lifecycle__step"
                  aria-current={stage === step.id ? 'step' : undefined}
                >
                  <span>{step.label}</span>
                  {index < STAGE_STEPS.length - 1 ? (
                    <span aria-hidden="true">→</span>
                  ) : null}
                </li>
              ))}
            </ol>
          </div>
          <UiButton
            variant="outline"
            icon="stop"
            disabled={!canCancel}
            onClick={handleCancel}
          >
            Cancel
          </UiButton>
        </div>
      )}

      {!mime && (
        <>
          <div
            className={
              busy
                ? 'vl-card vl-attach-dropzone vl-attach-dropzone--disabled'
                : 'vl-card vl-attach-dropzone'
            }
            data-drag-over={dragOver ? 'true' : 'false'}
            onDragEnter={handleDragEnter}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={handleDropzoneClick}
          >
            <div className="vl-attach-dropzone__header">
              <span className="vl-attach-dropzone__icon" aria-hidden="true">
                <UiIcon name="document" size={24} />
              </span>
              <div className="vl-attach-dropzone__copy">
                <p className="vl-attach-dropzone__title">
                  Import local file — stays on this device
                </p>
                <p className="vl-attach-dropzone__formats vl-tabular">
                  Accepted: {acceptedExtensions.join(', ')} · up to{' '}
                  {formatAttachmentBytes(IMPORT_BYTES)}
                </p>
              </div>
            </div>

            <div className="vl-attach-dropzone__control">
              <label
                htmlFor={fileInputId}
                className="vl-attach-dropzone__label"
              >
                Select local file
              </label>
              <input
                ref={fileInputRef}
                id={fileInputId}
                className="vl-attach-dropzone__input"
                type="file"
                accept={acceptedExtensions.join(',')}
                disabled={busy}
                onChange={handleBrowse}
              />
            </div>
          </div>

          {validationError ? (
            <UiBanner tone="danger" message={validationError} />
          ) : null}

          {selectedFile ? (
            <div className="vl-attach-selection vl-tabular">
              <UiChip
                icon="document"
                label={selectedFile.file.name}
                locator={formatAttachmentBytes(selectedFile.file.size)}
                disabled={busy}
                onRemove={clearSelectedFile}
                removeLabel={`Remove ${selectedFile.file.name}`}
              />
              <UiStatusPill
                label={selectedFile.mime}
                tone="neutral"
                icon="document"
              />
            </div>
          ) : null}

          <div className="vl-attach-actions">
            <UiButton
              variant="primary"
              icon="shield"
              disabled={busy || !selectedFile}
              busy={busy && stage === 'confirming'}
              onClick={() => {
                if (!selectedFile || busy || active.current) return;
                if (!window.confirm('Store this original on this device?')) {
                  setStage('cancelled');
                  setStatus(
                    'Attachment cancelled — original file was not stored.',
                  );
                  return;
                }
                const fileToAttach = selectedFile.file;
                void work('confirming', 'complete', async signal => {
                  await workspace.attachOriginal(
                    id,
                    revision,
                    fileToAttach,
                    signal,
                  );
                  if (!signal.aborted) await onChanged();
                  return 'completed';
                });
              }}
            >
              Attach original
            </UiButton>
            {selectedFile ? (
              <UiButton
                variant="ghost"
                disabled={busy}
                onClick={clearSelectedFile}
              >
                Cancel selection
              </UiButton>
            ) : null}
          </div>
        </>
      )}

      {mime && TEXT_MIMES.has(mime) && (
        <div className="vl-card vl-attach-card">
          <div className="vl-attach-card__header">
            <div className="vl-attach-card__badges">
              <UiStatusPill label={mime} tone="neutral" icon="document" />
              <UiStatusPill
                label="Local parser"
                tone="privacy"
                icon="shield"
              />
            </div>
            <UiButton
              variant="secondary"
              icon="document"
              disabled={busy}
              busy={busy && stage === 'extracting'}
              onClick={() =>
                void work('extracting', 'preview', async signal => {
                  const preview = await workspace.previewAttachmentText(
                    id,
                    revision,
                    mime as TextMime,
                    signal,
                  );
                  if (!signal.aborted) setText(preview);
                  return 'completed';
                })
              }
            >
              Preview extracted text
            </UiButton>
          </div>

          {text ? (
            <div className="vl-attach-viewer">
              <p className="vl-attach-viewer__meta vl-tabular">
                Encoding: {text.encoding} · Parser v{text.parserVersion} ·{' '}
                {text.text.length} characters
              </p>
              <pre className="vl-attach-viewer__pre">{text.text}</pre>
              <div className="vl-attach-actions">
                <UiButton
                  variant="primary"
                  icon="check"
                  disabled={busy}
                  busy={busy && stage === 'confirming'}
                  onClick={() =>
                    void work('confirming', 'complete', async signal => {
                      await workspace.confirmAttachmentText(
                        id,
                        revision,
                        text,
                        signal,
                      );
                      if (!signal.aborted) {
                        setText(null);
                        await onChanged();
                      }
                      return 'completed';
                    })
                  }
                >
                  Confirm text import
                </UiButton>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {mime === 'application/pdf' && (
        <div className="vl-card vl-attach-card">
          <div className="vl-attach-card__header">
            <div className="vl-attach-card__badges">
              <UiStatusPill
                label="application/pdf"
                tone="neutral"
                icon="document"
              />
              <UiStatusPill
                label={
                  pdfAvailable ? 'Local PDF worker ready' : 'PDF worker gated'
                }
                tone={pdfAvailable ? 'privacy' : 'warning'}
                icon={pdfAvailable ? 'shield' : 'warning'}
              />
            </div>
          </div>

          {!pdfAvailable ? (
            <UiBanner
              tone="warning"
              message="Local PDF extraction is unavailable until the isolated PDF worker runtime is verified."
            />
          ) : null}

          <div className="vl-attach-range-grid">
            <UiTextInput
              label="First page"
              type="number"
              min={1}
              max={100}
              step={1}
              disabled={busy}
              value={startRaw}
              onChange={event => {
                setStartRaw(event.target.value);
                setPdf(null);
              }}
            />
            <UiTextInput
              label="Last page"
              type="number"
              min={1}
              max={100}
              step={1}
              disabled={busy}
              value={endRaw}
              onChange={event => {
                setEndRaw(event.target.value);
                setPdf(null);
              }}
            />
          </div>

          {!pdfRange.ok ? (
            <UiBanner tone="danger" message={pdfRange.message} />
          ) : null}

          <div className="vl-attach-actions">
            <UiButton
              variant="secondary"
              icon="document"
              disabled={busy || !pdfAvailable || !pdfRange.ok}
              busy={busy && stage === 'extracting'}
              onClick={() => {
                if (!pdfRange.ok || !pdfAvailable) return;
                const { start, end } = pdfRange;
                void work('extracting', 'preview', async signal => {
                  const preview = await workspace.previewAttachmentPdf(
                    id,
                    revision,
                    start,
                    end,
                    signal,
                  );
                  if (!signal.aborted) setPdf(preview);
                  return 'completed';
                });
              }}
            >
              Extract selected pages locally
            </UiButton>
          </div>

          {pdf ? (
            <div className="vl-attach-viewer">
              <p className="vl-attach-viewer__meta vl-tabular">
                Status: {pdf.status} · Extracted {pdf.pages.length} of{' '}
                {pdf.originalPages} pages · missing pages:{' '}
                {pdf.missing.join(', ') || 'none'}
              </p>

              {(pdf.partial ||
                pdf.missing.length > 0 ||
                pdf.status !== 'text') && (
                <UiBanner
                  tone="warning"
                  message={
                    pdf.status === 'no-text'
                      ? `No extractable text found in selected PDF pages (missing or image-only pages: ${pdf.missing.join(', ') || 'all selected'}).`
                      : `Partial PDF extraction (${pdf.pages.length} of ${pdf.originalPages} document pages). Missing or empty pages: ${pdf.missing.join(', ') || 'unselected pages'}.`
                  }
                />
              )}

              {pdf.pages.length > 0 ? (
                <div className="vl-attach-pages">
                  {pdf.pages.map(page => (
                    <details key={page.page} className="vl-attach-page">
                      <summary className="vl-attach-page__summary">
                        <span>Page {page.page}</span>
                        <span className="vl-text-meta vl-tabular">
                          {page.text.length} chars
                        </span>
                      </summary>
                      <pre className="vl-attach-viewer__pre">{page.text}</pre>
                    </details>
                  ))}
                </div>
              ) : null}

              <div className="vl-attach-actions">
                <UiButton
                  variant="primary"
                  icon="check"
                  disabled={busy || pdf.status === 'no-text'}
                  busy={busy && stage === 'confirming'}
                  onClick={() => {
                    if (busy || active.current || pdf.status === 'no-text') {
                      return;
                    }
                    if (
                      pdf.partial &&
                      !window.confirm(
                        'Accept the partial selection and missing pages?',
                      )
                    ) {
                      setStage('cancelled');
                      setStatus(
                        'Partial PDF import cancelled — pages were not imported.',
                      );
                      return;
                    }
                    void work('confirming', 'complete', async signal => {
                      await workspace.confirmAttachmentPdf(
                        id,
                        revision,
                        pdf,
                        pdf.partial,
                        signal,
                      );
                      if (!signal.aborted) {
                        setPdf(null);
                        await onChanged();
                      }
                      return 'completed';
                    });
                  }}
                >
                  Confirm extracted pages
                </UiButton>
              </div>
            </div>
          ) : null}
        </div>
      )}

      {mime === 'text/csv' && (
        <CsvAttachmentPanel
          workspace={workspace}
          id={id}
          revision={revision}
          kind="document"
          mime={mime}
        />
      )}

      {(mime === 'image/png' || mime === 'image/jpeg') && (
        <div className="vl-card vl-attach-card">
          <div className="vl-attach-card__header">
            <div className="vl-attach-card__badges">
              <UiStatusPill label={mime} tone="neutral" icon="document" />
              <UiStatusPill
                label={
                  imageAvailable
                    ? 'Gemini Nano multimodal ready'
                    : 'Multimodal Nano unavailable'
                }
                tone={imageAvailable ? 'privacy' : 'warning'}
                icon={imageAvailable ? 'shield' : 'warning'}
              />
            </div>
          </div>

          <p className="vl-attach-card__meta">
            Local image verified ({mime}).{' '}
            {imageAvailable
              ? 'On-device image analysis available.'
              : 'On-device image model analysis requires verified multimodal Nano readiness.'}
          </p>

          <UiTextInput
            label="Local image question"
            helperText="Ask a question about this image on device (or leave blank for a general summary)."
            value={prompt}
            maxLength={4000}
            disabled={busy}
            onChange={event => {
              setPrompt(event.target.value);
              setAnswer('');
            }}
          />

          <div className="vl-attach-actions">
            <UiButton
              variant="primary"
              icon="shield"
              disabled={busy || !imageAvailable}
              busy={busy && stage === 'extracting'}
              onClick={() =>
                void work('extracting', 'complete', async signal => {
                  setAnswer('');
                  const result = await workspace.analyzeAttachmentImage(
                    id,
                    revision,
                    mime,
                    prompt,
                    signal,
                  );
                  if (!signal.aborted) setAnswer(result.text);
                  return 'completed';
                })
              }
            >
              Analyze image on device
            </UiButton>
          </div>

          {answer ? (
            <div className="vl-attach-answer">
              <div className="vl-attach-card__badges">
                <UiStatusPill
                  label="ON_DEVICE"
                  tone="privacy"
                  icon="shield"
                />
              </div>
              <pre className="vl-attach-viewer__pre">{answer}</pre>
            </div>
          ) : null}
        </div>
      )}

      {(mime === DOCX || mime === XLSX) && !officeAvailable && (
        <UiBanner
          tone="warning"
          message="Local Office document and worksheet inspection is unavailable until local Office runtime readiness is verified."
        />
      )}

      {mime === 'video/mp4' && !videoAvailable && (
        <UiBanner
          tone="warning"
          message="Local MP4 video keyframe extraction is unavailable until local video runtime readiness is verified."
        />
      )}

      {mime && (
        <OptionalAttachmentPanel
          workspace={workspace}
          id={id}
          revision={revision}
          mime={mime}
          onChanged={onChanged}
        />
      )}

      <p role="status" aria-live="polite" className="vl-attach-status">
        {status}
      </p>
    </section>
  );
}
