import { useEffect, useState, type FormEvent } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { NormalRecord } from '../core/storage/schema';
import { SafeMarkdown } from './SafeMarkdown';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiTextarea, UiTextInput } from './UiField';
import { UiStatusPill } from './UiStatus';
import './knowledge.css';

export interface LocalRecordEditorProps {
  record: NormalRecord;
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  lockEpoch?: number | undefined;
}

export function LocalRecordEditor({
  record,
  workspace,
  onChanged,
  lockEpoch = 0,
}: LocalRecordEditorProps) {
  const fields = record.payload.fields as { text: string; parser?: unknown };
  const initialTags = record.payload.tags.join(', ');
  const [title, setTitle] = useState(record.payload.title);
  const [text, setText] = useState(fields.text);
  const [tags, setTags] = useState(initialTags);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    setPreview(false);
  }, [lockEpoch]);

  useEffect(() => {
    const nextFields = record.payload.fields as { text: string; parser?: unknown };
    setTitle(record.payload.title);
    setText(nextFields.text);
    setTags(record.payload.tags.join(', '));
    setError('');
    setStatus('');
  }, [record.metadata.id, record.metadata.revision, record.payload.title, record.payload.tags, record.payload.fields]);

  const isParsedDocument = Boolean(fields.parser);
  const dirty =
    title !== record.payload.title ||
    text !== fields.text ||
    tags !== initialTags;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      await workspace.edit(record.metadata.id, record.metadata.revision, {
        title,
        tags: tags
          .split(',')
          .map(t => t.trim())
          .filter(Boolean),
        fields: { ...fields, text },
      });
      await onChanged();
      setStatus('Revision saved locally.');
    } catch {
      setError('Could not save this revision.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="vl-card vl-record-editor"
      aria-label="Edit local record"
      onSubmit={handleSubmit}
    >
      <div className="vl-record-editor__header">
        <div className="vl-record-editor__meta">
          <span className="vl-record-card__kind">{record.metadata.kind}</span>
          <span className="vl-text-meta vl-tabular">
            Revision {record.metadata.revision}
          </span>
        </div>
        {dirty ? (
          <UiStatusPill tone="warning" icon="warning" label="Unsaved changes" />
        ) : null}
      </div>

      {isParsedDocument ? (
        <UiBanner
          tone="info"
          message="Extracted document text is read-only. You can still update the title and tags."
        />
      ) : null}

      <UiTextInput
        label="Title"
        value={title}
        maxLength={256}
        required
        disabled={busy}
        onChange={event => setTitle(event.target.value)}
      />

      <UiTextarea
        label="Content"
        value={text}
        minRows={6}
        maxHeight={360}
        maxLength={131072}
        readOnly={isParsedDocument}
        disabled={busy}
        onChange={event => setText(event.target.value)}
      />

      {record.metadata.kind === 'note' ? (
        <div className="vl-record-editor__preview-wrap">
          <UiButton
            variant="outline"
            icon={preview ? 'eye-off' : 'eye'}
            aria-expanded={preview}
            onClick={() => setPreview(value => !value)}
          >
            {preview ? 'Hide preview' : 'Preview Markdown'}
          </UiButton>
          {preview ? (
            <div className="vl-record-editor__preview">
              <SafeMarkdown text={text} enhanced />
            </div>
          ) : null}
        </div>
      ) : null}

      <UiTextInput
        label="Tags"
        value={tags}
        maxLength={2048}
        helperText="Comma-separated local tags."
        disabled={busy}
        onChange={event => setTags(event.target.value)}
      />

      {error ? <UiBanner tone="danger" message={error} /> : null}

      <div className="vl-record-editor__actions">
        <UiButton
          type="submit"
          variant="primary"
          icon="check"
          busy={busy}
          disabled={busy}
        >
          Save revision
        </UiButton>
        <p role="status" aria-live="polite" className="vl-text-meta">
          {status}
        </p>
      </div>
    </form>
  );
}
