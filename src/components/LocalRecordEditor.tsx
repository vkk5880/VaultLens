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
import { readSetupPreferences } from './OnboardingWizard';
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

export interface AutoNameWorkspaceLike {
  suggestTitle?: (
    text: string,
    kind?: string,
  ) => Promise<string | null | undefined>;
  autoNameRecord?: (
    text: string,
    kind?: string,
  ) => Promise<string | { title?: string | null | undefined } | null | undefined>;
}

export function isBlankOrDefaultNoteTitle(
  title: string,
  includeChatDefault = false,
): boolean {
  const normalized = title.trim().toLowerCase();
  if (!normalized || normalized === 'untitled note') return true;
  if (includeChatDefault && normalized === 'note from chat') return true;
  return false;
}

export function suggestSmartTitle(text: string, fallback = 'Untitled note'): string {
  const lines = text
    .replace(/```[\s\S]*?```/g, ' ')
    .split(/\r?\n/)
    .map(line =>
      line
        .replace(/^\s{0,3}(?:#{1,6}\s+|>\s+|[-*+]\s+|\d+[.)]\s+)/, '')
        .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
        .replace(/[*_`~]/g, '')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(line => line.length > 0 && /[A-Za-z0-9]/.test(line));

  const first = lines[0];
  if (!first) return fallback;

  let candidate = first.replace(/[:;,\-–—]+$/g, '').trim();
  if (candidate.length > 60) {
    const sliced = candidate.slice(0, 60);
    const lastSpace = sliced.lastIndexOf(' ');
    candidate = (lastSpace >= 20 ? sliced.slice(0, lastSpace) : sliced)
      .replace(/[:;,\-–—]+$/g, '')
      .trim();
  }
  return candidate.slice(0, 256) || fallback;
}

export async function resolveAutoNoteTitle(
  workspace: unknown,
  text: string,
  kind = 'note',
  fallback = 'Untitled note',
): Promise<string> {
  const trimmed = text.trim();
  if (!trimmed) return fallback;
  const ext = workspace as AutoNameWorkspaceLike | null | undefined;
  if (typeof ext?.suggestTitle === 'function') {
    try {
      const suggested = await ext.suggestTitle(trimmed, kind);
      const cleaned =
        typeof suggested === 'string'
          ? suggested.replace(/\s+/g, ' ').trim().slice(0, 256)
          : '';
      if (cleaned) return cleaned;
    } catch {
      // Fall back to legacy/local title generation when model suggestion is unavailable.
    }
  }
  const candidateFn = ext?.autoNameRecord;
  if (typeof candidateFn === 'function' && candidateFn.length <= 2) {
    try {
      const result = await candidateFn.call(workspace, trimmed, kind);
      const raw =
        typeof result === 'string'
          ? result
          : result && typeof result === 'object' && typeof result.title === 'string'
            ? result.title
            : '';
      const cleaned = raw.replace(/\s+/g, ' ').trim().slice(0, 256);
      if (cleaned) return cleaned;
    } catch {
      // Fall back to local smart title generation when AI auto-naming is unavailable.
    }
  }
  return suggestSmartTitle(trimmed, fallback);
}

export interface LocalRecordEditorProps {
  record: NormalRecord;
  workspace: LocalWorkspace;
  onChanged: () => Promise<void>;
  lockEpoch?: number | undefined;
  savedDraft?: RecordEditorDraft | undefined;
  onDraftChange?: ((draft: RecordEditorDraft | null) => void) | undefined;
  draftMode?: boolean | undefined;
  onSaveNew?:
    | ((input: { title: string; text: string; tags: string[] }) => Promise<void>)
    | undefined;
  onCancelNew?: (() => void) | undefined;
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
  draftMode = false,
  onSaveNew,
  onCancelNew,
}: LocalRecordEditorProps) {
  const fields = record.payload.fields as { text: string; parser?: unknown };
  const initialTags = record.payload.tags.join(', ');

  const [title, setTitle] = useState(() => savedDraft?.title ?? record.payload.title);
  const [text, setText] = useState(() => savedDraft?.text ?? fields.text);
  const [tags, setTags] = useState(() => savedDraft?.tags ?? initialTags);
  const [busy, setBusy] = useState(false);
  const [autoNaming, setAutoNaming] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [savedRevision, setSavedRevision] = useState<number | null>(null);

  const formRef = useRef<HTMLFormElement | null>(null);
  const justSavedRef = useRef(false);
  const prevLockEpochRef = useRef(lockEpoch);
  const currentRecordIdRef = useRef(record.metadata.id);
  currentRecordIdRef.current = record.metadata.id;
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
    setAutoNaming(false);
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
    setAutoNaming(false);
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
    if (!notify || draftMode) return;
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
  }, [dirty, draftMode, record.metadata.revision, title, text, tags]);

  function handleDiscard() {
    if (busy || autoNaming) return;
    if (draftMode) {
      onCancelNew?.();
      return;
    }
    setTitle(record.payload.title);
    setText(fields.text);
    setTags(initialTags);
    setError('');
    setStatus('');
    onDraftChangeRef.current?.(null);
  }

  async function handleAutoName() {
    if (busy || autoNaming || !text.trim()) return;
    const targetId = record.metadata.id;
    setAutoNaming(true);
    setError('');
    setStatus('');
    try {
      const suggested = await resolveAutoNoteTitle(
        workspace,
        text,
        record.metadata.kind,
        record.metadata.kind === 'note' ? 'Untitled note' : `Untitled ${record.metadata.kind}`,
      );
      if (currentRecordIdRef.current !== targetId) return;
      setTitle(suggested);
      setStatus('Title generated from content.');
    } finally {
      if (currentRecordIdRef.current === targetId) {
        setAutoNaming(false);
      }
    }
  }

  async function saveCurrentDraft() {
    if (busy || autoNaming) return;
    const parsedTags = parseTagList(tags);
    if (parsedTags.error) {
      setError(parsedTags.error);
      return;
    }
    if (isBlankOrDefaultNoteTitle(title) && !text.trim()) {
      setError(draftMode ? 'Enter a title or note content before saving.' : 'Title is required.');
      return;
    }

    setBusy(true);
    setError('');
    setStatus('');
    try {
      const defaultTitle =
        record.metadata.kind === 'note' ? 'Untitled note' : `Untitled ${record.metadata.kind}`;
      const { autoNameNotesAndChats } = readSetupPreferences();
      const resolvedTitle = isBlankOrDefaultNoteTitle(title)
        ? autoNameNotesAndChats
          ? await resolveAutoNoteTitle(workspace, text, record.metadata.kind, defaultTitle)
          : title.trim() || defaultTitle
        : title;
      setTitle(resolvedTitle);

      if (draftMode && onSaveNew) {
        await onSaveNew({
          title: resolvedTitle,
          text,
          tags: parsedTags.tags,
        });
        return;
      }

      const result = await workspace.edit(record.metadata.id, record.metadata.revision, {
        title: resolvedTitle,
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
      setError(draftMode ? 'Could not save this note.' : 'Could not save this revision.');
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
      if (!busy && !autoNaming && (draftMode ? Boolean(title.trim() || text.trim()) : dirty)) {
        void saveCurrentDraft();
      }
    }
  }

  const canSubmit = draftMode ? Boolean(title.trim() || text.trim()) : dirty;

  return (
    <form
      ref={formRef}
      className="vl-card vl-record-editor"
      aria-label={draftMode ? 'Create local note' : 'Edit local record'}
      noValidate
      onSubmit={event => void handleSubmit(event)}
      onKeyDown={handleFormKeyDown}
    >
      <div className="vl-record-editor__header">
        <div className="vl-record-editor__meta">
          <span className="vl-record-card__kind">
            {draftMode ? 'New note' : record.metadata.kind}
          </span>
          <span className="vl-text-meta vl-tabular">
            {draftMode ? 'Unsaved draft' : `Revision ${record.metadata.revision}`}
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

      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 14rem', minWidth: 0 }}>
          <UiTextInput
            label="Title"
            value={title}
            maxLength={256}
            placeholder={
              record.metadata.kind === 'note'
                ? 'Leave blank to auto-name from your note'
                : undefined
            }
            disabled={busy || autoNaming}
            onChange={event => {
              setTitle(event.target.value);
              if (status) setStatus('');
              if (error) setError('');
            }}
          />
        </div>
        <UiButton
          type="button"
          variant="outline"
          busy={autoNaming}
          disabled={busy || autoNaming || !text.trim()}
          onClick={() => void handleAutoName()}
        >
          Auto-name
        </UiButton>
      </div>

      {record.metadata.kind === 'note' ? (
        <MarkdownEditor
          label="Content"
          value={text}
          onChange={nextText => {
            setText(nextText);
            if (status) setStatus('');
            if (error) setError('');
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
            if (error) setError('');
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
          disabled={busy || autoNaming || !canSubmit}
        >
          {draftMode ? 'Save note' : 'Save revision'}
        </UiButton>
        {dirty || draftMode ? (
          <UiButton
            type="button"
            variant="ghost"
            icon="close"
            disabled={busy || autoNaming}
            onClick={handleDiscard}
          >
            {draftMode ? 'Cancel' : 'Discard changes'}
          </UiButton>
        ) : null}
        <p role="status" aria-live="polite" className="vl-text-meta">
          {status}
        </p>
      </div>
    </form>
  );
}
