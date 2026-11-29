import { useEffect, useId, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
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
import { UiBanner } from './UiFeedback';
import { UiChip, UiStatusPill } from './UiStatus';
import './attachments.css';

export interface AttachmentPanelProps {
  workspace: LocalWorkspace;
  record: NormalRecord;
  onChanged: () => Promise<void>;
}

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
        message: 'Office (.docx, .xlsx) import is unavailable on this device until local Office processing is verified.',
      };
    }
    expectedMime = ext === 'docx' ? DOCX : XLSX;
  } else if (ext === 'mp4') {
    if (!gates.videoAvailable) {
      return {
        ok: false,
        message: 'Video (.mp4) import is unavailable on this device until local video sampling is verified.',
      };
    }
    expectedMime = 'video/mp4';
  }

  if (!expectedMime) {
    return {
      ok: false,
      message: 'Unsupported file format. Choose a supported local document, dataset, or image file.',
    };
  }

  if (
    file.type &&
    file.type !== expectedMime &&
    !(expectedMime === 'text/csv' && file.type === 'application/vnd.ms-excel') &&
    !(expectedMime === 'text/markdown' && file.type === 'text/plain')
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

export function AttachmentPanel({
  workspace,
  record,
  onChanged,
}: AttachmentPanelProps) {
  const { id, revision } = record.metadata;
  const mime = record.payload.mime;
  const fileInputId = useId();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedFile, setSelectedFile] = useState<{ file: File; mime: string } | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState<
    Awaited<ReturnType<LocalWorkspace['previewAttachmentText']>> | null
  >(null);
  const [pdf, setPdf] = useState<PdfPreview | null>(null);
  const [start, setStart] = useState(1);
  const [end, setEnd] = useState(1);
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
    setStatus('');
    setText(null);
    setPdf(null);
    setPrompt('');
    setAnswer('');
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [workspace, id, revision]);

  async function work(task: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const ctrl = new AbortController();
    active.current = ctrl;
    setBusy(true);
    setStatus('');
    try {
      await task(ctrl.signal);
      if (!ctrl.signal.aborted) setStatus('Local operation complete.');
    } catch {
      if (!ctrl.signal.aborted) {
        setStatus('Operation unavailable, invalid or record changed.');
      }
    } finally {
      if (active.current === ctrl) {
        active.current = null;
        if (!ctrl.signal.aborted) setBusy(false);
      }
    }
  }

  if (!workspace.attachmentAvailable('original')) {
    return (
      <UiBanner
        tone="warning"
        message="Attachment processing requires verified local runtime readiness."
      />
    );
  }

  const officeAvailable = workspace.attachmentAvailable('office');
  const videoAvailable = workspace.attachmentAvailable('video');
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
    if (!busy) setDragOver(true);
  }

  function handleDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setDragOver(false);
    if (busy) return;
    processCandidate(event.dataTransfer?.files?.[0]);
  }

  return (
    <section aria-label="Document attachments" className="vl-attach-panel">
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
              <label htmlFor={fileInputId} className="vl-attach-dropzone__label">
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
              busy={busy}
              onClick={() =>
                void work(async signal => {
                  if (
                    !selectedFile ||
                    !window.confirm('Store this original on this device?')
                  ) {
                    return;
                  }
                  await workspace.attachOriginal(
                    id,
                    revision,
                    selectedFile.file,
                    signal,
                  );
                  if (!signal.aborted) await onChanged();
                })
              }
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
      {mime &&
        ['text/plain', 'text/markdown', 'application/json'].includes(mime) && (
          <>
            <button
              disabled={busy}
              onClick={() =>
                void work(async s => {
                  const p = await workspace.previewAttachmentText(
                    id,
                    revision,
                    mime as TextMime,
                    s,
                  );
                  if (!s.aborted) setText(p);
                })
              }
            >
              Preview extracted text
            </button>
            {text && (
              <>
                <pre>{text.text}</pre>
                <button
                  disabled={busy}
                  onClick={() =>
                    void work(async s => {
                      await workspace.confirmAttachmentText(
                        id,
                        revision,
                        text,
                        s,
                      );
                      if (!s.aborted) await onChanged();
                    })
                  }
                >
                  Confirm text import
                </button>
              </>
            )}
          </>
        )}
      {mime === 'application/pdf' && (
        <>
          <label>
            First page
            <input
              type="number"
              min="1"
              max="100"
              value={start}
              onChange={e => setStart(Number(e.target.value))}
            />
          </label>
          <label>
            Last page
            <input
              type="number"
              min="1"
              max="100"
              value={end}
              onChange={e => setEnd(Number(e.target.value))}
            />
          </label>
          <button
            disabled={busy || !workspace.attachmentAvailable('pdf')}
            onClick={() =>
              void work(async s => {
                const p = await workspace.previewAttachmentPdf(
                  id,
                  revision,
                  start,
                  end,
                  s,
                );
                if (!s.aborted) setPdf(p);
              })
            }
          >
            Extract selected pages locally
          </button>
          {pdf && (
            <>
              <p>
                {pdf.status}; missing pages: {pdf.missing.join(', ') || 'none'}
              </p>
              {pdf.pages.map(p => (
                <details key={p.page}>
                  <summary>Page {p.page}</summary>
                  <pre>{p.text}</pre>
                </details>
              ))}
              <button
                disabled={busy || pdf.status === 'no-text'}
                onClick={() =>
                  void work(async s => {
                    const partial =
                      !pdf.partial ||
                      window.confirm(
                        'Accept the partial selection and missing pages?',
                      );
                    if (!partial) return;
                    await workspace.confirmAttachmentPdf(
                      id,
                      revision,
                      pdf,
                      partial,
                      s,
                    );
                    if (!s.aborted) await onChanged();
                  })
                }
              >
                Confirm extracted pages
              </button>
            </>
          )}
        </>
      )}
      {mime === 'text/csv' && (
        <CsvAttachmentPanel workspace={workspace} id={id} revision={revision} />
      )}
      {(mime === 'image/png' || mime === 'image/jpeg') && (
        <>
          <p>
            Local image verified ({mime}).{' '}
            {workspace.attachmentAvailable('image')
              ? 'On-device image analysis available.'
              : 'On-device image model analysis requires verified multimodal Nano readiness.'}
          </p>
          <label>
            Local image question
            <input
              value={prompt}
              maxLength={4000}
              onChange={e => {
                setPrompt(e.target.value);
                setAnswer('');
              }}
            />
          </label>
          <button
            disabled={busy || !workspace.attachmentAvailable('image')}
            onClick={() =>
              void work(async s => {
                setAnswer('');
                const result = await workspace.analyzeAttachmentImage(
                  id,
                  revision,
                  mime,
                  prompt,
                  s,
                );
                if (!s.aborted) setAnswer(result.text);
              })
            }
          >
            Analyze image on device
          </button>
          {answer && <pre>{answer}</pre>}
        </>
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
      {busy && (
        <button
          onClick={() => {
            active.current?.abort();
            active.current = null;
            setBusy(false);
            setStatus('Cancelled.');
          }}
        >
          Cancel
        </button>
      )}
      <p role="status" aria-live="polite" className="vl-attach-status">
        {status}
      </p>
    </section>
  );
}
