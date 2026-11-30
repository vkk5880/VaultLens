import { useContext, useEffect, useRef, useState, type FormEvent } from 'react';
import type { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { Turn } from '../core/storage/schema';
import { LocalDraftActions } from './LocalDraftActions';
import { isBlankOrDefaultNoteTitle, resolveAutoNoteTitle } from './LocalRecordEditor';
import { readSetupPreferences } from './OnboardingWizard';
import { MarkdownEditor } from './MarkdownEditor';
import { SourceNavigationContext } from './SourceViewer';
import { UiButton } from './UiButton';
import { UiBanner } from './UiFeedback';
import { UiTextInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import './editor.css';

export interface SaveNoteProps {
  workspace: LocalWorkspace;
  thread: string;
  revision: number;
  turn: Turn;
  onSaved: () => Promise<void>;
  disabled: boolean;
  lockEpoch?: number | undefined;
}

export function safeMarkdownFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  return (slug || 'vaultlens-note') + '.md';
}

export function SaveNote({
  workspace,
  thread,
  revision,
  turn,
  onSaved,
  disabled,
  lockEpoch = 0,
}: SaveNoteProps) {
  const openSourceRecord = useContext(SourceNavigationContext);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [autoNaming, setAutoNaming] = useState(false);
  const [confirmMode, setConfirmMode] = useState<'save' | 'export' | null>(null);
  const [sessionKey, setSessionKey] = useState(0);
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);

  const active = useRef<AbortController | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const restoreFocusPending = useRef(false);
  const sessionRef = useRef(0);

  useEffect(
    () => () => {
      active.current?.abort();
      active.current = null;
      restoreFocusPending.current = false;
      sessionRef.current += 1;
      setOpen(false);
      setConfirmMode(null);
      setText('');
      setTitle('');
      setError('');
      setStatus('');
      setBusy(false);
      setAutoNaming(false);
      setSavedNoteId(null);
      setSavedNotice(false);
      setSessionKey(current => current + 1);
    },
    [workspace, thread, revision, turn.id, lockEpoch],
  );

  useEffect(() => {
    if (!open && restoreFocusPending.current) {
      restoreFocusPending.current = false;
      trigger.current?.focus();
    }
  }, [open]);

  function close(restoreFocus = false) {
    active.current?.abort();
    active.current = null;
    restoreFocusPending.current = restoreFocus;
    sessionRef.current += 1;
    setConfirmMode(null);
    setOpen(false);
    setText('');
    setTitle('');
    setError('');
    setStatus('');
    setBusy(false);
    setAutoNaming(false);
    setSessionKey(current => current + 1);
  }

  function handleOpen() {
    sessionRef.current += 1;
    setTitle('Note from chat');
    setText(turn.text);
    setError('');
    setStatus('');
    setAutoNaming(false);
    setSavedNotice(false);
    setSavedNoteId(null);
    setConfirmMode(null);
    setSessionKey(current => current + 1);
    setOpen(true);
  }

  async function handleAutoName() {
    if (disabled || busy || autoNaming || !text.trim()) return;
    const ticket = sessionRef.current;
    setAutoNaming(true);
    setError('');
    setStatus('');
    try {
      const suggested = await resolveAutoNoteTitle(workspace, text, 'note', 'Note from chat');
      if (sessionRef.current !== ticket) return;
      setTitle(suggested);
      setStatus('Note title generated from content.');
    } finally {
      if (sessionRef.current === ticket) {
        setAutoNaming(false);
      }
    }
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || busy || autoNaming || active.current || !text.trim()) {
      return;
    }
    setConfirmMode('save');
  }

  async function confirmSaveNote() {
    if (disabled || busy || autoNaming || active.current || !text.trim()) {
      return;
    }
    const lease = new AbortController();
    active.current = lease;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      const { autoNameNotesAndChats } = readSetupPreferences();
      const resolvedTitle = isBlankOrDefaultNoteTitle(title, true)
        ? autoNameNotesAndChats
          ? await resolveAutoNoteTitle(workspace, text, 'note', 'Note from chat')
          : title.trim() || 'Note from chat'
        : title.trim();
      if (lease.signal.aborted) return;
      const saved = await workspace.saveCompletedNote(
        thread,
        revision,
        turn.id,
        resolvedTitle,
        text,
        true,
        lease.signal,
      );
      if (!lease.signal.aborted) {
        const createdId =
          (saved as { receipt?: { id?: string }; id?: string } | undefined)?.receipt?.id ??
          (saved as { id?: string } | undefined)?.id ??
          null;
        close(true);
        setSavedNoteId(createdId);
        setSavedNotice(true);
        await onSaved();
      }
    } catch {
      if (!lease.signal.aborted) {
        setConfirmMode(null);
        setError('Note could not be saved. Draft retained; check the source revision.');
      }
    } finally {
      if (active.current === lease) {
        active.current = null;
        setBusy(false);
      }
    }
  }

  function exportMarkdown() {
    if (disabled || busy || !text.trim()) return;
    setConfirmMode(null);
    const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = safeMarkdownFilename(title);
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setStatus('Reviewed Markdown exported locally.');
    } finally {
      window.setTimeout(() => {
        if (typeof URL.revokeObjectURL === 'function') {
          URL.revokeObjectURL(url);
        }
      }, 0);
    }
  }

  if (turn.role !== 'assistant' || turn.status !== 'complete') {
    return null;
  }

  return (
    <div className={open ? 'vl-save-note-wrap vl-save-note-wrap--open' : 'vl-save-note-wrap'}>
      {!open ? (
        <div className="vl-save-note__trigger-row">
          <UiButton
            ref={trigger}
            variant="ghost"
            icon="note"
            iconSize={16}
            disabled={disabled}
            onClick={handleOpen}
          >
            Edit and save as note
          </UiButton>
          {savedNotice ? (
            <span role="status" aria-live="polite" className="vl-save-note__saved">
              <UiStatusPill tone="privacy" icon="check" label="Saved to Notes" />
              {openSourceRecord && savedNoteId ? (
                <UiButton
                  variant="ghost"
                  icon="document"
                  iconSize={16}
                  onClick={() => openSourceRecord(savedNoteId)}
                >
                  Open note
                </UiButton>
              ) : null}
            </span>
          ) : null}
        </div>
      ) : (
        <form
          className="vl-dialog vl-save-note"
          aria-label="Save completed response"
          noValidate
          onSubmit={handleSubmit}
        >
          <div className="vl-save-note__header">
            <div className="vl-save-note__title-group">
              <h4 className="vl-heading-card">Save answer as note</h4>
              <UiStatusPill
                tone="privacy"
                icon="note"
                label={`Normal local storage — linked to chat rev ${revision}`}
              />
            </div>
            <p className="vl-text-meta vl-save-note__lead">
              Saved in Normal local storage (not encrypted Vault). The original chat revision
              remains linked.
            </p>
          </div>

          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <div style={{ flex: '1 1 14rem', minWidth: 0 }}>
              <UiTextInput
                label="Note title"
                value={title}
                maxLength={256}
                placeholder="Leave blank to auto-name from note content"
                disabled={busy || disabled || autoNaming}
                onChange={event => setTitle(event.target.value)}
              />
            </div>
            <UiButton
              type="button"
              variant="outline"
              busy={autoNaming}
              disabled={busy || disabled || autoNaming || !text.trim()}
              onClick={() => void handleAutoName()}
            >
              Auto-name
            </UiButton>
          </div>

          <MarkdownEditor
            value={text}
            onChange={setText}
            disabled={busy || disabled}
            styleNonce={workspace.markdownEditorNonce}
            sessionKey={sessionKey}
          />

          <LocalDraftActions
            workspace={workspace}
            id={thread}
            revision={revision}
            text={text}
            disabled={busy || disabled}
            onApply={setText}
          />

          {error ? <UiBanner tone="danger" message={error} /> : null}

          <div className="vl-save-note__actions">
            <UiButton
              type="submit"
              variant="primary"
              icon="check"
              busy={busy}
              disabled={busy || disabled || autoNaming || !text.trim()}
            >
              Save reviewed note
            </UiButton>
            <UiButton
              variant="outline"
              icon="document"
              disabled={busy || disabled || !text.trim()}
              onClick={() => setConfirmMode('export')}
            >
              Export Markdown (.md)
            </UiButton>
            <UiButton variant="ghost" icon="close" onClick={() => close(true)}>
              Cancel note draft
            </UiButton>
          </div>

          <p role="status" aria-live="polite" className="vl-text-meta vl-save-note__status">
            {status}
          </p>

          <UiDialog
            open={confirmMode === 'save'}
            onClose={() => {
              if (!busy) setConfirmMode(null);
            }}
            closeDisabled={busy}
            title="Save reviewed note"
            description={`Save this reviewed Markdown draft as a local-only Normal note linked to chat rev ${revision}? Normal storage is not the encrypted Vault.`}
            footer={
              <>
                <UiButton
                  variant="outline"
                  disabled={busy}
                  onClick={() => setConfirmMode(null)}
                >
                  Cancel
                </UiButton>
                <UiButton
                  variant="primary"
                  icon="check"
                  busy={busy}
                  disabled={busy || disabled || !text.trim()}
                  onClick={() => void confirmSaveNote()}
                >
                  Confirm save note
                </UiButton>
              </>
            }
          >
            <p className="vl-text-meta">
              Lineage links this note to the exact completed assistant turn in chat revision{' '}
              <span className="vl-tabular">{revision}</span>.
            </p>
          </UiDialog>

          <UiDialog
            open={confirmMode === 'export'}
            onClose={() => setConfirmMode(null)}
            title="Export Markdown (.md)"
            description="Download this reviewed Markdown draft as a local .md file? Nothing is transmitted over the network."
            footer={
              <>
                <UiButton variant="outline" onClick={() => setConfirmMode(null)}>
                  Cancel
                </UiButton>
                <UiButton
                  variant="primary"
                  icon="document"
                  disabled={busy || disabled || !text.trim()}
                  onClick={exportMarkdown}
                >
                  Download .md file
                </UiButton>
              </>
            }
          >
            <p className="vl-text-meta">
              Target filename: <code>{safeMarkdownFilename(title)}</code>. Downloaded files live
              outside VaultLens storage policies.
            </p>
          </UiDialog>
        </form>
      )}
    </div>
  );
}
