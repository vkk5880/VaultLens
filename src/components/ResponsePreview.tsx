import { useEffect, useRef, useState, type FormEvent } from 'react';
import { matchesSource, type Source } from '../core/contracts/domain';
import type { BoundResponseBlock } from '../core/contracts/response-blocks';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import { MarkdownEditor } from './MarkdownEditor';
import { UiButton, UiIcon } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiTextInput } from './UiField';
import { UiStatusPill, UiTabs } from './UiStatus';
import './rich-response.css';

export type BoundReferencePreviewBlock = Extract<
  BoundResponseBlock,
  { kind: 'reference-preview' }
>;
export type ResponsePreviewMode = 'inline' | 'workspace';

export interface ResponsePreviewProps {
  block: BoundReferencePreviewBlock;
  workspace?: LocalWorkspace | undefined;
  threadId?: string | undefined;
  revision?: number | undefined;
  turnId?: string | undefined;
  turnEvidence?: readonly Source[] | undefined;
  lockEpoch?: number | undefined;
  mode?: ResponsePreviewMode | undefined;
  onOpenWorkspace?: ((triggerEl: HTMLElement) => void) | undefined;
  onChanged?: (() => Promise<void>) | undefined;
}

type ResolvedSourceResult = NonNullable<
  Awaited<ReturnType<LocalWorkspace['resolveChatSource']>>
>;

interface EditableNormalNote {
  readonly id: string;
  readonly revision: number;
  readonly title: string;
  readonly tags: readonly string[];
  readonly fields: Record<string, unknown> & { readonly text: string };
}

const WORKSPACE_EDIT_TABS = [
  { id: 'preview', label: 'Preview' },
  { id: 'edit', label: 'Edit' },
] as const;

const INLINE_MAX_LINES = 6;
const INLINE_MAX_CHARS = 420;

function clampInlineExcerpt(text: string): { preview: string; clamped: boolean } {
  const lines = text.split('\n');
  const slicedLines = lines.slice(0, INLINE_MAX_LINES);
  let joined = slicedLines.join('\n');
  let clamped = lines.length > INLINE_MAX_LINES;
  if (joined.length > INLINE_MAX_CHARS) {
    joined = joined.slice(0, INLINE_MAX_CHARS);
    clamped = true;
  }
  return {
    preview: clamped ? `${joined.trimEnd()}…` : joined,
    clamped,
  };
}

function ResponsePreviewSession({
  block,
  workspace,
  threadId,
  revision,
  turnId,
  turnEvidence,
  lockEpoch = 0,
  mode = 'inline',
  onOpenWorkspace,
  onChanged,
}: ResponsePreviewProps) {
  const controllerRef = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'unavailable'>('loading');
  const [resolvedEntry, setResolvedEntry] = useState<{
    workspace: LocalWorkspace;
    value: ResolvedSourceResult;
  } | null>(null);
  const [editableEntry, setEditableEntry] = useState<{
    workspace: LocalWorkspace;
    note: EditableNormalNote;
  } | null>(null);
  const [sourceExpanded, setSourceExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<'preview' | 'edit'>('preview');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftText, setDraftText] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [saveStatus, setSaveStatus] = useState('');

  const evidenceAllowed =
    (block.recordKind as string) !== 'secret' &&
    (turnEvidence === undefined || turnEvidence.some(ev => matchesSource(ev, block.source)));

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;
    setResolvedEntry(null);
    setEditableEntry(null);
    setSourceExpanded(false);
    setActiveTab('preview');
    setDraftTitle('');
    setDraftText('');
    setSaving(false);
    setSaveError('');
    setSaveStatus('');

    if (
      !evidenceAllowed ||
      !workspace ||
      !threadId ||
      revision === undefined ||
      !turnId
    ) {
      setStatus('unavailable');
      return;
    }

    const lease = new AbortController();
    controllerRef.current = lease;
    setStatus('loading');

    void (async () => {
      try {
        const resolved = await workspace.resolveChatSource(
          threadId,
          revision,
          turnId,
          block.source,
          lease.signal,
        );
        if (lease.signal.aborted) return;
        if (!resolved || resolved.revision !== block.source.revision) {
          setResolvedEntry(null);
          setEditableEntry(null);
          setStatus('unavailable');
          return;
        }

        let verifiedNote: EditableNormalNote | null = null;
        if (
          mode === 'workspace' &&
          block.recordKind === 'note' &&
          typeof workspace.read === 'function'
        ) {
          try {
            const record = await workspace.read(block.source.id);
            if (lease.signal.aborted) return;
            const fields = record?.payload.fields as
              | (Record<string, unknown> & { text?: unknown; parser?: unknown })
              | undefined;
            if (
              record &&
              record.metadata.id === block.source.id &&
              record.metadata.profileId === block.source.profileId &&
              record.metadata.state === 'active' &&
              record.metadata.policy.storage === 'NORMAL' &&
              record.metadata.kind === 'note' &&
              record.metadata.revision === block.source.revision &&
              !fields?.parser &&
              typeof fields?.text === 'string'
            ) {
              verifiedNote = {
                id: record.metadata.id,
                revision: record.metadata.revision,
                title: record.payload.title,
                tags: [...record.payload.tags],
                fields: { ...fields, text: fields.text },
              };
            }
          } catch {
            verifiedNote = null;
          }
        }

        if (lease.signal.aborted) return;
        setResolvedEntry({ workspace, value: resolved });
        if (verifiedNote) {
          setEditableEntry({ workspace, note: verifiedNote });
          setDraftTitle(verifiedNote.title);
          setDraftText(verifiedNote.fields.text);
        } else {
          setEditableEntry(null);
        }
        setStatus('ready');
      } catch {
        if (!lease.signal.aborted) {
          setResolvedEntry(null);
          setEditableEntry(null);
          setStatus('unavailable');
        }
      }
    })();

    return () => {
      lease.abort();
      controllerRef.current = null;
    };
  }, [
    evidenceAllowed,
    workspace,
    threadId,
    revision,
    turnId,
    block.source,
    block.recordKind,
    mode,
  ]);

  const resolved =
    workspace && resolvedEntry?.workspace === workspace ? resolvedEntry.value : null;
  const editableNote =
    workspace && editableEntry?.workspace === workspace ? editableEntry.note : null;

  if (!evidenceAllowed || status === 'unavailable' || (status === 'ready' && !resolved)) {
    return (
      <div role="status" className="vl-source-status">
        <UiStatusPill tone="warning" icon="warning" label="Source unavailable or changed." />
      </div>
    );
  }

  if (status === 'loading' || !resolved) {
    return (
      <div role="status" className="vl-source-status">
        <UiStatusPill tone="neutral" pending label="Checking current source…" />
      </div>
    );
  }

  async function handleSaveRevision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspace || !editableNote || saving) return;
    setSaving(true);
    setSaveError('');
    setSaveStatus('');
    try {
      const result = await workspace.edit(editableNote.id, editableNote.revision, {
        title: draftTitle,
        tags: [...editableNote.tags],
        fields: { ...editableNote.fields, text: draftText },
      });
      const nextRev = result.receipt.revision;
      setEditableEntry({
        workspace,
        note: {
          ...editableNote,
          revision: nextRev,
          title: draftTitle,
          fields: { ...editableNote.fields, text: draftText },
        },
      });
      setResolvedEntry(prev =>
        prev && prev.workspace === workspace
          ? {
              workspace,
              value: {
                ...prev.value,
                title: draftTitle,
                text: draftText.slice(0, 8192),
                partial: draftText.length > 8192,
                revision: nextRev,
              },
            }
          : prev,
      );
      await onChanged?.();
      setSaveStatus('Revision saved locally.');
    } catch {
      setSaveError('Could not save this revision.');
    } finally {
      setSaving(false);
    }
  }

  const iconName = block.recordKind === 'note' ? 'note' : 'document';
  const shortened = resolved.partial || block.truncatedExcerpt;

  if (mode === 'inline') {
    const { preview, clamped } = clampInlineExcerpt(resolved.text);
    const displayedText = sourceExpanded ? resolved.text : preview;

    return (
      <div
        className="vl-response-preview"
        data-mode="inline"
        style={{ display: 'grid', gap: 'var(--space-3)', minWidth: 0 }}
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--space-2)',
          }}
        >
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
            <UiIcon name={iconName} size={16} />
            <strong style={{ overflowWrap: 'anywhere' }}>{resolved.title}</strong>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
            <UiStatusPill tone="neutral" icon={iconName} label={`rev ${resolved.revision}`} />
            {resolved.page !== null && (
              <UiStatusPill tone="neutral" icon="info" label={`page ${resolved.page}`} />
            )}
            {(shortened || clamped) && (
              <UiStatusPill tone="warning" icon="warning" label="shortened excerpt" />
            )}
          </div>
        </div>

        <p className="vl-rich-card__excerpt">{displayedText}</p>

        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
          <UiButton
            variant="outline"
            icon={sourceExpanded ? 'close' : 'document'}
            iconSize={16}
            aria-expanded={sourceExpanded}
            onClick={() => setSourceExpanded(prev => !prev)}
          >
            {sourceExpanded ? 'Close Source' : 'Open Source'}
          </UiButton>
          {onOpenWorkspace && (
            <UiButton
              variant="outline"
              icon="expand"
              iconSize={16}
              onClick={event => onOpenWorkspace(event.currentTarget)}
            >
              Open in Workspace
            </UiButton>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className="vl-response-preview"
      data-mode="workspace"
      style={{ display: 'grid', gap: 'var(--space-3)', minWidth: 0 }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 'var(--space-2)',
        }}
      >
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 'var(--space-2)', minWidth: 0 }}>
          <UiIcon name={iconName} size={18} />
          <strong style={{ overflowWrap: 'anywhere' }}>{resolved.title}</strong>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
          <UiStatusPill tone="neutral" icon={iconName} label={`rev ${resolved.revision}`} />
          {resolved.page !== null && (
            <UiStatusPill tone="neutral" icon="info" label={`page ${resolved.page}`} />
          )}
          {shortened && (
            <UiStatusPill tone="warning" icon="warning" label="shortened excerpt" />
          )}
        </div>
      </div>

      {editableNote && (
        <UiTabs
          variant="underline"
          label="Note artifact view"
          tabs={WORKSPACE_EDIT_TABS}
          activeId={activeTab}
          onSelect={id => {
            if (id === 'preview' || id === 'edit') {
              setActiveTab(id);
            }
          }}
        />
      )}

      {editableNote && activeTab === 'edit' ? (
        <form
          aria-label="Edit referenced note"
          onSubmit={handleSaveRevision}
          style={{ display: 'grid', gap: 'var(--space-3)', minWidth: 0 }}
        >
          <UiTextInput
            label="Note title"
            value={draftTitle}
            maxLength={256}
            required
            disabled={saving}
            onChange={event => setDraftTitle(event.target.value)}
          />
          <MarkdownEditor
            label="Note content"
            value={draftText}
            onChange={setDraftText}
            disabled={saving}
            styleNonce={workspace?.markdownEditorNonce}
            sessionKey={`${editableNote.id}:${editableNote.revision}:${lockEpoch}`}
          />
          {saveError ? <UiBanner tone="danger" message={saveError} /> : null}
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 'var(--space-2)' }}>
            <UiButton
              type="submit"
              variant="primary"
              icon="check"
              busy={saving}
              disabled={saving}
            >
              Save revision
            </UiButton>
            <p role="status" aria-live="polite" className="vl-text-meta" style={{ margin: 0 }}>
              {saveStatus}
            </p>
          </div>
        </form>
      ) : (
        <p className="vl-rich-card__excerpt">{resolved.text}</p>
      )}
    </div>
  );
}

export function ResponsePreview(props: ResponsePreviewProps) {
  const {
    block,
    threadId,
    revision,
    turnId,
    lockEpoch = 0,
    mode = 'inline',
  } = props;

  const scopeKey = [
    threadId ?? '',
    revision ?? '',
    turnId ?? '',
    block.blockId,
    block.source.id,
    block.source.revision,
    block.source.page ?? '',
    block.source.offsets
      ? `${block.source.offsets.start}:${block.source.offsets.end}`
      : '',
    lockEpoch,
    mode,
  ].join('|');

  return <ResponsePreviewSession key={scopeKey} {...props} />;
}
