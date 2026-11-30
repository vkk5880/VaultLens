import { useContext, useId, useState, type FormEvent } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import { UiButton, UiIcon } from './UiButton';
import { UiBanner, UiMenu, type UiMenuItem } from './UiFeedback';
import { UiTextInput } from './UiField';
import { UiDialog } from './UiOverlay';
import { WorkspaceSidebarContext } from './WorkspaceFrame';

export interface ChatSidebarProps {
  records: readonly NormalRecord[];
  selected: string | null;
  onSelect: (id: string) => void;
  onRename?:
    | ((id: string, revision: number, title: string) => Promise<void> | void)
    | undefined;
  onDelete?: ((id: string, revision: number) => Promise<void> | void) | undefined;
  disabled?: boolean | undefined;
  now?: Date | number | undefined;
  className?: string | undefined;
}

type DateBucket = 'Today' | 'Previous 7 Days' | 'Older';

interface ThreadDialogTarget {
  readonly id: string;
  readonly revision: number;
  readonly title: string;
}

const BUCKET_ORDER: readonly DateBucket[] = ['Today', 'Previous 7 Days', 'Older'];
const MS_PER_DAY = 86_400_000;

function getDateBucket(updatedAt: string, todayStartMs: number, weekStartMs: number): DateBucket {
  const timestamp = Date.parse(updatedAt);
  if (!Number.isFinite(timestamp)) return 'Older';
  if (timestamp >= todayStartMs) return 'Today';
  if (timestamp >= weekStartMs) return 'Previous 7 Days';
  return 'Older';
}

function broadcastWorkspaceRefresh(afterInvalidate?: () => void) {
  if (typeof BroadcastChannel === 'function') {
    const channel = new BroadcastChannel('vaultlens:knowledge-changed');
    channel.postMessage({ type: 'invalidate' });
    channel.close();
  }
  if (afterInvalidate && typeof window !== 'undefined') {
    window.setTimeout(afterInvalidate, 25);
  }
}

export function ChatSidebar({
  records,
  selected,
  onSelect,
  onRename,
  onDelete,
  disabled = false,
  now,
  className,
}: ChatSidebarProps) {
  const sidebarCtx = useContext(WorkspaceSidebarContext);
  const renameFormId = useId();
  const [renameTarget, setRenameTarget] = useState<ThreadDialogTarget | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<ThreadDialogTarget | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const hostWorkspace = sidebarCtx?.workspace ?? null;
  const canRenameViaWorkspace =
    hostWorkspace !== null && typeof hostWorkspace.renameChat === 'function';
  const canDeleteViaWorkspace =
    hostWorkspace !== null && typeof hostWorkspace.delete === 'function';

  const canRename = Boolean(onRename || canRenameViaWorkspace);
  const canDelete = Boolean(onDelete || canDeleteViaWorkspace);
  const hasThreadActions = canRename || canDelete;
  const actionsLocked = disabled || Boolean(sidebarCtx?.disabled) || submitting;

  const referenceDate = now instanceof Date ? now : new Date(now ?? Date.now());
  const todayStartMs = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  ).getTime();
  const weekStartMs = todayStartMs - 7 * MS_PER_DAY;

  const chats = records
    .filter(
      record =>
        record.metadata.kind === 'chat' &&
        record.metadata.policy.storage === 'NORMAL' &&
        record.metadata.state !== 'deleted',
    )
    .slice()
    .sort((a, b) => {
      const timeDiff = Date.parse(b.metadata.updatedAt) - Date.parse(a.metadata.updatedAt);
      if (Number.isFinite(timeDiff) && timeDiff !== 0) return timeDiff;
      return a.metadata.id.localeCompare(b.metadata.id);
    });

  const grouped: Record<DateBucket, NormalRecord[]> = {
    Today: [],
    'Previous 7 Days': [],
    Older: [],
  };

  for (const record of chats) {
    const bucket = getDateBucket(record.metadata.updatedAt, todayStartMs, weekStartMs);
    grouped[bucket].push(record);
  }

  function closeRenameDialog() {
    if (submitting) return;
    setRenameTarget(null);
    setRenameError('');
  }

  function closeDeleteDialog() {
    if (submitting) return;
    setDeleteTarget(null);
    setDeleteError('');
  }

  async function handleRenameSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!renameTarget || submitting) return;
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError('Please enter a title.');
      return;
    }
    if (trimmed.length > 256) {
      setRenameError('Title must be 256 characters or fewer.');
      return;
    }
    if (!onRename && hostWorkspace && !hostWorkspace.chatAIIdle) {
      setRenameError('Finish or cancel the active AI operation before renaming.');
      return;
    }

    const target = renameTarget;
    const wasSelected = selected === target.id;
    setSubmitting(true);
    setRenameError('');
    try {
      if (onRename) {
        await onRename(target.id, target.revision, trimmed);
      } else if (hostWorkspace) {
        await hostWorkspace.renameChat(target.id, target.revision, trimmed);
        broadcastWorkspaceRefresh(wasSelected ? () => onSelect(target.id) : undefined);
      }
      setRenameTarget(null);
    } catch {
      setRenameError('Unable to rename chat.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteConfirm() {
    if (!deleteTarget || submitting) return;
    if (!onDelete && hostWorkspace && !hostWorkspace.chatAIIdle) {
      setDeleteError('Finish or cancel the active AI operation before deleting.');
      return;
    }

    const target = deleteTarget;
    setSubmitting(true);
    setDeleteError('');
    try {
      if (onDelete) {
        await onDelete(target.id, target.revision);
      } else if (hostWorkspace) {
        await hostWorkspace.delete(target.id, target.revision);
        broadcastWorkspaceRefresh();
      }
      setDeleteTarget(null);
    } catch {
      setDeleteError('Delete failed or chat changed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <nav
        aria-label="Chat history"
        data-chat-count={chats.length}
        className={className ? `vl-chat-history ${className}` : 'vl-chat-history'}
      >
        {chats.length === 0 ? (
          <p className="vl-chat-history__empty">No saved chats.</p>
        ) : (
          BUCKET_ORDER.map(bucket => {
            const items = grouped[bucket];
            if (items.length === 0) return null;
            return (
              <section
                key={bucket}
                className="vl-chat-history__group"
                data-chat-group={bucket}
              >
                <h3 className="vl-chat-history__heading vl-text-meta">{bucket}</h3>
                <ul className="vl-chat-history__list">
                  {items.map(record => {
                    const title = record.payload.title || 'Untitled chat';
                    const isSelected = selected === record.metadata.id;
                    const menuItems: UiMenuItem[] = [];

                    if (canRename) {
                      menuItems.push({
                        id: 'rename',
                        label: 'Rename chat',
                        icon: 'edit',
                        disabled: actionsLocked,
                        onSelect: () => {
                          setRenameValue(record.payload.title || '');
                          setRenameError('');
                          setRenameTarget({
                            id: record.metadata.id,
                            revision: record.metadata.revision,
                            title,
                          });
                        },
                      });
                    }

                    if (canDelete) {
                      menuItems.push({
                        id: 'delete',
                        label: 'Delete chat',
                        icon: 'trash',
                        tone: 'danger',
                        disabled: actionsLocked,
                        onSelect: () => {
                          setDeleteError('');
                          setDeleteTarget({
                            id: record.metadata.id,
                            revision: record.metadata.revision,
                            title,
                          });
                        },
                      });
                    }

                    return (
                      <li
                        key={record.metadata.id}
                        className="vl-chat-history__entry"
                        data-chat-id={record.metadata.id}
                      >
                        <div
                          className={
                            isSelected
                              ? 'vl-chat-history__row vl-chat-history__row--selected'
                              : 'vl-chat-history__row'
                          }
                        >
                          <button
                            type="button"
                            className={
                              isSelected
                                ? 'vl-chat-history__item vl-text-nav vl-selected'
                                : 'vl-chat-history__item vl-text-nav'
                            }
                            aria-current={isSelected ? 'true' : undefined}
                            title={title}
                            onClick={() => onSelect(record.metadata.id)}
                          >
                            <UiIcon
                              name="chat"
                              size={14}
                              className="vl-chat-history__icon"
                            />
                            <span className="vl-chat-history__label">{title}</span>
                          </button>

                          {hasThreadActions ? (
                            <UiMenu
                              label="Chat options"
                              triggerVariant="icon"
                              triggerIcon="more"
                              align="end"
                              className="vl-chat-history__actions"
                              items={menuItems}
                            />
                          ) : null}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })
        )}
      </nav>

      <UiDialog
        open={renameTarget !== null}
        onClose={closeRenameDialog}
        title="Rename chat"
        description="Choose a local chat title (1–256 characters)."
        closeDisabled={submitting}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={submitting}
              onClick={closeRenameDialog}
            >
              Cancel
            </UiButton>
            <UiButton
              type="submit"
              form={renameFormId}
              variant="primary"
              busy={submitting}
            >
              Save title
            </UiButton>
          </>
        }
      >
        <form id={renameFormId} onSubmit={event => void handleRenameSubmit(event)}>
          <UiTextInput
            label="Chat title"
            value={renameValue}
            error={renameError || undefined}
            maxLength={300}
            disabled={submitting}
            onChange={event => {
              setRenameValue(event.target.value);
              if (renameError) setRenameError('');
            }}
          />
        </form>
      </UiDialog>

      <UiDialog
        open={deleteTarget !== null}
        onClose={closeDeleteDialog}
        title="Delete chat"
        description="This action removes the active local revision."
        closeDisabled={submitting}
        footer={
          <>
            <UiButton
              variant="outline"
              disabled={submitting}
              onClick={closeDeleteDialog}
            >
              Cancel
            </UiButton>
            <UiButton
              variant="destructive"
              destructiveTone="solid"
              busy={submitting}
              onClick={() => void handleDeleteConfirm()}
            >
              Confirm delete
            </UiButton>
          </>
        }
      >
        <p>
          Deleting this chat removes its current revision from local storage. Background
          search index cleanup may settle asynchronously, and local deletion does not alter
          previously exported backup files.
        </p>
        {deleteError ? <UiBanner tone="danger" message={deleteError} /> : null}
      </UiDialog>
    </>
  );
}
