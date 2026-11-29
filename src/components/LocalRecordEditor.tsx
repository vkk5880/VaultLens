import {
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { NormalRecord } from '../core/storage/schema';
import { MarkdownEditor } from './MarkdownEditor';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiTextarea, UiTextInput } from './UiField';
import { UiStatusPill } from './UiStatus';
import './knowledge.css';

export interface RecordEditorDraft {
  readonly baseRevision: number;
  readonly title: string;
  readonly text: string;
  readonly tags: string;
}

export interface LocalRecordEditorProps {
  record: NormalRecord;
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  lockEpoch?: number | undefined;
  savedDraft?: RecordEditorDraft | undefined;
  onDraftChange?: ((draft: RecordEditorDraft | null) => void) | undefined;
}

function parseTagList(raw: string): { tags: string[]; error?: string } {
  const unique = Array.from(
    new Set(
      raw
        .split(',')
        .map(tag => tag.trim())
        .filter(Boolean),
    ),
  );
  if (unique.length > 32) {
    return { tags: unique, error: 'Use 32 tags or fewer per record.' };
  }
  if (unique.some(tag => tag.length > 64)) {
    return { tags: unique, error: 'Each tag must be 64 characters or fewer.' };
  }
  return { tags: unique };
}

export function LocalRecordEditor({
  record,
  workspace,
  onChanged,
  lockEpoch = 0,
  savedDraft,
  onDraftChange,
}: LocalRecordEditorProps) {
  const fields = record.payload.fields as { text: string; parser?: unknown };
  const initialTags = record.payload.tags.join(', ');

  const [title, setTitle] = useState(() => savedDraft?.title ?? record.payload.title);
  const [text, setText] = useState(() => savedDraft?.text ?? fields.text);
  const [tags, setTags] = useState(() => savedDraft?.tags ?? initialTags);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [savedRevision, setSavedRevision] = useState<number | null>(null);

  const formRef = useRef<HTMLFormElement | null>(null);
  const justSavedRef = useRef(false);
  const prevLockEpochRef = useRef(lockEpoch);
  const lastRecordPayloadRef = useRef({
    id: record.metadata.id,
    title: record.payload.title,
    text: fields.text,
    tags: initialTags,
  });
  const onDraftChangeRef = useRef(onDraftChange);
  onDraftChangeRef.current = onDraftChange;
  const savedDraftRef = useRef(savedDraft);
  savedDraftRef.current = savedDraft;

  useEffect(() => {
    const nextFields = record.payload.fields as { text: string; parser?: unknown };
    const nextTags = record.payload.tags.join(', ');
    const prev = lastRecordPayloadRef.current;
    const sameRecord = prev.id === record.metadata.id;
    const payloadUnchanged =
      sameRecord &&
      prev.title === record.payload.title &&
      prev.text === nextFields.text &&
      prev.tags === nextTags;

    lastRecordPayloadRef.current = {
      id: record.metadata.id,
      title: record.payload.title,
      text: nextFields.text,
      tags: nextTags,
    };

    if (justSavedRef.current && sameRecord) {
      justSavedRef.current = false;
      setTitle(record.payload.title);
      setText(nextFields.text);
      setTags(nextTags);
      setError('');
      setSavedRevision(record.metadata.revision);
      return;
    }

    // If only metadata/policy revision changed (e.g. LocalRecordPolicy update) while payload is unchanged,
    // preserve any unsaved edits in the editor so user work is never lost.
    if (payloadUnchanged) {
      return;
    }

    const restored = !sameRecord ? savedDraftRef.current : undefined;
    setTitle(restored?.title ?? record.payload.title);
    setText(restored?.text ?? nextFields.text);
    setTags(restored?.tags ?? nextTags);
    setError('');
    setStatus('');
    if (!sameRecord) {
      setSavedRevision(null);
    }
  }, [
    record.metadata.id,
    record.metadata.revision,
    record.payload.title,
    record.payload.tags,
    record.payload.fields,
  ]);

  useEffect(() => {
    if (prevLockEpochRef.current === lockEpoch) return;
    prevLockEpochRef.current = lockEpoch;
    setStatus('');
    setError('');
    setSavedRevision(null);
  }, [lockEpoch]);

  const isParsedDocument = Boolean(fields.parser);
  const dirty =
    title !== record.payload.title ||
    text !== fields.text ||
    tags !== initialTags;

  useEffect(() => {
    const notify = onDraftChangeRef.current;
    if (!notify) return;
    if (dirty) {
      notify({
        baseRevision: record.metadata.revision,
        title,
        text,
        tags,
      });
    } else {
      notify(null);
    }
  }, [dirty, record.metadata.revision, title, text, tags]);

  function handleDiscard() {
    if (busy) return;
    setTitle(record.payload.title);
    setText(fields.text);
    setTags(initialTags);
    setError('');
    setStatus('');
    onDraftChangeRef.current?.(null);
  }

  async function saveCurrentDraft() {
    if (busy) return;
    if (!title.trim()) {
      setError('Title is required.');
      return;
    }
    const parsedTags = parseTagList(tags);
    if (parsedTags.error) {
      setError(parsedTags.error);
      return;
    }
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const result = await workspace.edit(record.metadata.id, record.metadata.revision, {
        title,
        tags: parsedTags.tags,
        fields: { ...fields, text },
      });
      const nextRev =
        (result as { receipt?: { revision?: number }; revision?: number } | undefined)?.receipt
          ?.revision ??
        (result as { revision?: number } | undefined)?.revision ??
        record.metadata.revision + 1;
      justSavedRef.current = true;
      setSavedRevision(nextRev);
      onDraftChangeRef.current?.(null);
      await onChanged();
      setStatus(`Saved · Revision ${nextRev} stored locally.`);
    } catch {
      justSavedRef.current = false;
      setError('Could not save this revision.');
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await saveCurrentDraft();
  }

  function handleFormKeyDown(event: ReactKeyboardEvent<HTMLFormElement>) {
    if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 's') {
      event.preventDefault();
      if (!busy && dirty) void saveCurrentDraft();
    }
  }

  return (
    <form
      ref={formRef}
      className="vl-card vl-record-editor"
      aria-label="Edit local record"
      onSubmit={event => void handleSubmit(event)}
      onKeyDown={handleFormKeyDown}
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
        ) : savedRevision !== null ? (
          <UiStatusPill tone="privacy" icon="check" label="Saved" />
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
        onChange={event => {
          setTitle(event.target.value);
          if (status) setStatus('');
          if (error) setError('');
        }}
      />

      {record.metadata.kind === 'note' ? (
        <MarkdownEditor
          label="Content"
          value={text}
          onChange={nextText => {
            setText(nextText);
            if (status) setStatus('');
          }}
          disabled={busy || isParsedDocument}
          styleNonce={workspace.markdownEditorNonce}
          sessionKey={`${record.metadata.id}:${lockEpoch}`}
        />
      ) : (
        <UiTextarea
          label="Content"
          value={text}
          minRows={6}
          maxHeight={360}
          maxLength={131072}
          readOnly={isParsedDocument}
          disabled={busy}
          onChange={event => {
            setText(event.target.value);
            if (status) setStatus('');
          }}
        />
      )}

      <UiTextInput
        label="Tags"
        value={tags}
        maxLength={2048}
        helperText="Comma-separated local tags (up to 32 tags)."
        disabled={busy}
        onChange={event => {
          setTags(event.target.value);
          if (status) setStatus('');
          if (error) setError('');
        }}
      />

      {error ? <UiBanner tone="danger" message={error} /> : null}

      <div className="vl-record-editor__actions">
        <UiButton
          type="submit"
          variant="primary"
          icon="check"
          busy={busy}
          disabled={busy || !dirty}
        >
          Save revision
        </UiButton>
        {dirty ? (
          <UiButton
            type="button"
            variant="ghost"
            icon="close"
            disabled={busy}
            onClick={handleDiscard}
          >
            Discard changes
          </UiButton>
        ) : null}
        <p role="status" aria-live="polite" className="vl-text-meta">
          {status}
        </p>
      </div>
    </form>
  );
}
