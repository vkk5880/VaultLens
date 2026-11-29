import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { threadSchema, type NormalRecord } from '../core/storage/schema';
import type { WorkspaceRelease } from '../core/knowledge/local-workspace';
import { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { VaultWorkspace } from '../core/knowledge/vault-workspace';
import {
  ArtifactWorkspace,
  type ArtifactFollowUpContext,
} from './ArtifactWorkspace';
import { RecordActions } from './RecordActions';
import { VaultPanel } from './VaultPanel';
import { Settings } from './Settings';
import { KnowledgeBrowser, browserQuery, defaultBrowserFilters } from './KnowledgeBrowser';
import type { BrowserFilters } from './KnowledgeBrowser';
import { ChatSidebar } from './ChatSidebar';
import { KnowledgeCapture } from './KnowledgeCapture';
import { LocalRecordEditor } from './LocalRecordEditor';
import { AttachmentPanel } from './AttachmentPanel';
import { CsvAttachmentPanel } from './CsvAttachmentPanel';
import { LocalChat } from './LocalChat';
import { LocalRecordPolicy } from './LocalRecordPolicy';
import {
  KnowledgeRecordCard,
  LocalSearchResults,
  matchesSearchRevision,
} from './LocalSearchResults';
import type { LocalSearchView, LocalSearchHit } from './LocalSearchResults';
import { UiButton } from './UiButton';
import { UiBanner, UiEmptyState } from './UiFeedback';
import { UiDialog } from './UiOverlay';
import { UiStatusPill } from './UiStatus';
import { WorkspaceFrame, type WorkspaceSection } from './WorkspaceFrame';
import { WorkspaceWelcome } from './WorkspaceWelcome';
import './analytics.css';

type VaultSnapshot = ReturnType<VaultWorkspace['snapshot']>;

type PendingNavigation =
  | { kind: 'section'; section: WorkspaceSection }
  | { kind: 'record'; id: string; record?: NormalRecord | undefined }
  | { kind: 'new-chat' };

interface ArtifactStudioTarget {
  threadId: string;
  revision: number;
  turnId: string;
  blockId: string;
}

function isSpreadsheetMime(mime: string | null): boolean {
  return mime === 'text/csv' || (mime?.endsWith('spreadsheetml.sheet') ?? false);
}

function recordExcerpt(record: NormalRecord): string {
  const fields = record.payload.fields as { text?: unknown; value?: unknown };
  if (typeof fields.text === 'string' && fields.text.trim()) {
    return fields.text.trim().slice(0, 240);
  }
  if (typeof fields.value === 'string' && fields.value.trim()) {
    return fields.value.trim().slice(0, 240);
  }
  return '';
}

function sectionForRecord(record: NormalRecord, currentSection: WorkspaceSection): WorkspaceSection {
  if (record.metadata.kind === 'chat') return 'chats';
  if (record.metadata.kind === 'note') return 'notes';
  if (
    record.metadata.kind === 'dataset' ||
    (currentSection === 'analytics' &&
      record.metadata.kind === 'document' &&
      isSpreadsheetMime(record.payload.mime))
  ) {
    return 'analytics';
  }
  return 'knowledge';
}

export function LocalKnowledge({
  release,
  transitionVerified,
  recoveryVerified,
}: {
  release?: WorkspaceRelease;
  transitionVerified?: () => boolean;
  recoveryVerified?: () => boolean;
} = {}) {
  const [workspace, setWorkspace] = useState<LocalWorkspace | null>(null);
  const [vault, setVault] = useState<VaultWorkspace | null>(null);
  const [vaultSnap, setVaultSnap] = useState<VaultSnapshot | null>(null);
  const [records, setRecords] = useState<NormalRecord[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState('Opening local storage…');
  const [storageError, setStorageError] = useState<string | null>(null);
  const [section, setSection] = useState<WorkspaceSection>('chats');
  const [filters, setFilters] = useState<BrowserFilters>(defaultBrowserFilters);
  const [query, setQuery] = useState('');
  const [searchView, setSearchView] = useState<LocalSearchView | null>(null);
  const [listPartial, setListPartial] = useState(false);
  const [noteCaptureOpen, setNoteCaptureOpen] = useState(false);
  const [vaultLockEpoch, setVaultLockEpoch] = useState(0);
  const [recoveryAttention, setRecoveryAttention] = useState(false);
  const [pendingNav, setPendingNav] = useState<PendingNavigation | null>(null);
  const [cancellingNav, setCancellingNav] = useState(false);
  const [artifactTarget, setArtifactTarget] = useState<ArtifactStudioTarget | null>(null);
  const [followUpContext, setFollowUpContext] = useState<ArtifactFollowUpContext | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const artifactTriggerRef = useRef<HTMLElement | null>(null);

  const lastLockStateRef = useRef<string | null>(null);
  const onVaultLock = useCallback(() => setVaultLockEpoch(n => n + 1), []);
  const current = useRef<LocalWorkspace | null>(null);
  const generation = useRef(0);
  const searchGeneration = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const recordsRef = useRef<NormalRecord[]>([]);
  recordsRef.current = records;
  const sectionRef = useRef<WorkspaceSection>(section);
  sectionRef.current = section;
  const moveLease = useRef(false);
  const vaultBootingRef = useRef(false);
  const [moving, setMoving] = useState(false);

  const applySelection = useCallback((id: string | null, explicitRecord?: NormalRecord) => {
    selectedRef.current = id;
    setSelected(id);
    setArtifactTarget(null);
    setFollowUpContext(null);
    artifactTriggerRef.current = null;
    if (!id) return;
    const target = explicitRecord ?? recordsRef.current.find(r => r.metadata.id === id);
    if (target) {
      const targetSection = sectionForRecord(target, sectionRef.current);
      sectionRef.current = targetSection;
      setSection(targetSection);
    }
  }, []);

  const hasActiveOperation = useCallback(() => {
    if (moveLease.current) return true;
    const w = current.current;
    if (w === null || w.syncSelected || vaultBootingRef.current) return false;
    return !w.chatAIIdle;
  }, []);

  const selectRecord = useCallback(
    (id: string | null, explicitRecord?: NormalRecord) => {
      if (id && id !== selectedRef.current && hasActiveOperation()) {
        setPendingNav({ kind: 'record', id, record: explicitRecord });
        return;
      }
      applySelection(id, explicitRecord);
    },
    [applySelection, hasActiveOperation],
  );

  const commitSectionSwitch = useCallback(
    (nextSection: WorkspaceSection) => {
      searchGeneration.current++;
      setSearchView(null);
      setNoteCaptureOpen(false);
      setArtifactTarget(null);
      setFollowUpContext(null);
      artifactTriggerRef.current = null;
      if (nextSection !== 'settings') {
        applySelection(null);
      }
      sectionRef.current = nextSection;
      setSection(nextSection);
    },
    [applySelection],
  );

  const switchSection = useCallback(
    (nextSection: WorkspaceSection) => {
      if (nextSection !== sectionRef.current && hasActiveOperation()) {
        setPendingNav({ kind: 'section', section: nextSection });
        return;
      }
      commitSectionSwitch(nextSection);
    },
    [commitSectionSwitch, hasActiveOperation],
  );

  const refresh = useCallback(async () => {
    const w = current.current;
    if (!w) return;
    const ticket = ++generation.current;
    searchGeneration.current++;
    setSearchView(null);
    try {
      const result = await w.list();
      if (ticket !== generation.current || current.current !== w) return;
      const selectedId = selectedRef.current;
      let additional =
        result.partial && selectedId && !result.records.some(r => r.metadata.id === selectedId)
          ? await w.read(selectedId)
          : null;
      if (ticket !== generation.current || current.current !== w) return;
      // The user can select a different record while the bounded list is loading.
      const latestSelection = selectedRef.current;
      if (
        result.partial &&
        latestSelection &&
        latestSelection !== selectedId &&
        !result.records.some(r => r.metadata.id === latestSelection)
      ) {
        additional = await w.read(latestSelection);
        if (ticket !== generation.current || current.current !== w) return;
      }
      const next = additional ? [...result.records, additional] : result.records;
      recordsRef.current = next;
      setRecords(next);
      setListPartial(result.partial);
      setStorageError(null);
      if (selectedRef.current && !next.some(row => row.metadata.id === selectedRef.current)) {
        applySelection(null);
      }
      setStatus(
        result.partial ? 'Showing a bounded subset of saved records.' : 'Local storage ready.',
      );
    } catch {
      if (ticket === generation.current && current.current === w) {
        recordsRef.current = [];
        setRecords([]);
        setListPartial(false);
        applySelection(null);
        const message = 'Storage unavailable or changed. Reload to retry.';
        setStorageError(message);
        setStatus(message);
      }
    }
  }, [applySelection]);

  useEffect(() => {
    let disposed = false;
    let opened: LocalWorkspace | null = null;
    setWorkspace(null);
    setVault(null);
    setVaultSnap(null);
    setStorageError(null);
    setRecoveryAttention(false);
    lastLockStateRef.current = null;
    recordsRef.current = [];
    setRecords([]);
    applySelection(null);
    setSearchView(null);
    setPendingNav(null);
    vaultBootingRef.current = false;

    void LocalWorkspace.open(
      () => {
        if (!disposed) {
          searchGeneration.current++;
          setSearchView(null);
          setArtifactTarget(null);
          setFollowUpContext(null);
          artifactTriggerRef.current = null;
          recordsRef.current = [];
          setRecords([]);
          applySelection(null);
          void refresh();
        }
      },
      () => {
        if (!disposed) setStatus('Close other VaultLens tabs to finish the database upgrade.');
      },
      async (from, to) =>
        !disposed &&
        window.confirm(
          'Upgrade local database from version ' +
            from +
            ' to ' +
            to +
            '? Device Only is on; a recovery export is not authorized in this mode. Cancel to keep the existing database.',
        ),
      undefined,
      transitionVerified,
      recoveryVerified,
      release,
    )
      .then(w => {
        if (disposed) {
          w.close();
          return;
        }
        opened = w;
        current.current = w;
        setWorkspace(w);
        void refresh();
        vaultBootingRef.current = true;
        void w
          .openVault()
          .then(v => {
            if (!disposed && current.current === w) {
              setVault(v);
            }
          })
          .catch(() => {})
          .finally(() => {
            if (current.current === w) {
              vaultBootingRef.current = false;
            }
          });
        void w
          .recoverStartup()
          .then(async result => {
            if (!disposed) {
              await refresh();
              const hasPending = Boolean(
                result.cleanupPending || result.blobPending || result.indexPartial,
              );
              if (!disposed) {
                setRecoveryAttention(hasPending);
                if (hasPending) {
                  setStatus('Local recovery has pending work.');
                }
              }
            }
          })
          .catch(() => {
            if (!disposed) {
              setRecoveryAttention(true);
              setStatus('Some local recovery work is pending.');
            }
          });
      })
      .catch(() => {
        if (!disposed) {
          const message = 'Local storage unavailable. No records were changed.';
          setStorageError(message);
          setStatus(message);
        }
      });
    return () => {
      disposed = true;
      generation.current++;
      searchGeneration.current++;
      opened?.close();
      if (current.current === opened) current.current = null;
    };
  }, [refresh, release, transitionVerified, recoveryVerified, applySelection]);

  // Root-level VaultWorkspace lock observation active across all views.
  useEffect(() => {
    if (!vault) {
      setVaultSnap(null);
      return;
    }
    const syncVaultSnapshot = () => {
      const next = vault.snapshot();
      setVaultSnap(next);
      const lockKey = `${next.generation}:${next.unlocked}`;
      if (!next.unlocked && lastLockStateRef.current !== lockKey) {
        lastLockStateRef.current = lockKey;
        onVaultLock();
      } else if (next.unlocked) {
        lastLockStateRef.current = lockKey;
      }
    };
    syncVaultSnapshot();
    return vault.subscribe(syncVaultSnapshot);
  }, [vault, onVaultLock]);

  const createNewChat = useCallback(async () => {
    const w = current.current;
    if (!w) return;
    try {
      const receipt = await w.newChat('New chat');
      await refresh();
      if (current.current === w) {
        applySelection(receipt.id);
      }
    } catch {
      setStatus('Unable to create chat.');
    }
  }, [applySelection, refresh]);

  const requestNewChat = useCallback(() => {
    if (!current.current) return;
    if (hasActiveOperation()) {
      setPendingNav({ kind: 'new-chat' });
      return;
    }
    void createNewChat();
  }, [createNewChat, hasActiveOperation]);

  async function confirmCancelAndNavigate() {
    if (!pendingNav || moveLease.current || cancellingNav) return;
    const target = pendingNav;
    const w = current.current;
    setCancellingNav(true);
    try {
      if (w) {
        w.cancelAI();
        await w.cancelCloudAI().catch(() => {});
        if (w.onlineAllowed && !w.syncSelected) {
          await w.endBackupSession?.().catch(() => {});
        }
      }
      setPendingNav(null);
      if (target.kind === 'section') {
        commitSectionSwitch(target.section);
      } else if (target.kind === 'record') {
        applySelection(target.id, target.record);
      } else if (target.kind === 'new-chat') {
        await createNewChat();
      }
    } finally {
      setCancellingNav(false);
    }
  }

  const item = records.find(r => r.metadata.id === selected);
  const itemId = item?.metadata.id;
  const itemRevision = item?.metadata.revision;
  const [privacy, setPrivacy] = useState<{
    id: string;
    revision: number;
    locked: boolean;
    pending: boolean;
    remoteCleanupPending: boolean;
  } | null>(null);

  useEffect(() => {
    setPrivacy(null);
    if (!workspace || !itemId || itemRevision === undefined) return;
    let active = true;
    let reading = false;
    const inspect = async () => {
      if (reading) return;
      reading = true;
      try {
        const state = await workspace.recordPrivacyStatus(itemId, itemRevision);
        if (active) setPrivacy({ id: itemId, revision: itemRevision, ...state });
      } catch {
        if (active) {
          setPrivacy(null);
          void refresh();
        }
      } finally {
        reading = false;
      }
    };
    void inspect();
    const timer = window.setInterval(() => void inspect(), 1000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [workspace, itemId, itemRevision, refresh]);

  const selectedPrivacy =
    privacy?.id === itemId && privacy?.revision === itemRevision ? privacy : null;

  async function search() {
    if (!workspace || current.current !== workspace) return;
    const ticket = ++searchGeneration.current;
    setSearchView(null);
    applySelection(null);
    try {
      const result = await workspace.search(browserQuery(query, filters));
      if (ticket !== searchGeneration.current || current.current !== workspace) return;
      setSearchView(result);
      setStatus(
        result.status === 'partial'
          ? 'Partial search results.'
          : result.status === 'no-match'
            ? 'No matching records.'
            : 'Local search results.',
      );
    } catch {
      if (ticket === searchGeneration.current && current.current === workspace) {
        setStatus('Search unavailable.');
      }
    }
  }

  async function openSearchHit(hit: LocalSearchHit) {
    if (!workspace || current.current !== workspace) return;
    const ticket = ++searchGeneration.current;
    applySelection(null);
    try {
      const record = await workspace.read(hit.id);
      if (ticket !== searchGeneration.current || current.current !== workspace) return;
      if (!record || !matchesSearchRevision(hit, record)) {
        setSearchView(null);
        setStatus('Record changed. Search again.');
        return;
      }
      setRecords(previous => {
        const next = [...previous.filter(r => r.metadata.id !== hit.id), record];
        recordsRef.current = next;
        return next;
      });
      applySelection(hit.id, record);
    } catch {
      if (ticket === searchGeneration.current && current.current === workspace) {
        setSearchView(null);
        setStatus('Record unavailable. Search again.');
      }
    }
  }

  const activeItem =
    item && sectionForRecord(item, section) === section ? item : undefined;

  const renderSelectedDetails = (activeRecord: NormalRecord) => {
    if (!workspace) return null;
    return (
      <div
        key={activeRecord.metadata.id}
        className="vl-section"
      >
        <RecordActions
          record={activeRecord}
          selectedPrivacy={selectedPrivacy}
          vaultMovesEnabled={workspace.vaultMovesEnabled}
          moving={moving}
          onRename={
            activeRecord.metadata.kind === 'chat'
              ? async title => {
                  try {
                    await workspace.renameChat(
                      activeRecord.metadata.id,
                      activeRecord.metadata.revision,
                      title,
                    );
                    await refresh();
                  } catch {
                    setStatus('Unable to rename chat.');
                    throw new Error('RENAME_FAILED');
                  }
                }
              : undefined
          }
          onMoveToVault={async () => {
            if (
              moveLease.current ||
              !selectedPrivacy ||
              selectedPrivacy.locked ||
              selectedPrivacy.pending
            ) {
              return;
            }
            moveLease.current = true;
            setMoving(true);
            setArtifactTarget(null);
            setFollowUpContext(null);
            artifactTriggerRef.current = null;
            try {
              const result = await workspace.moveToVault(
                activeRecord.metadata.id,
                activeRecord.metadata.revision,
                true,
              );
              setRecords(old => old.filter(row => row.metadata.id !== activeRecord.metadata.id));
              if (selectedRef.current === activeRecord.metadata.id) applySelection(null);
              await refresh();
              setStatus(
                'Revision ' +
                  result.revision +
                  ' fenced locally. Encrypted move and cleanup are pending; unlock Vault to resume.',
              );
            } catch {
              setStatus('Move unavailable or Vault locked.');
              throw new Error('MOVE_FAILED');
            } finally {
              moveLease.current = false;
              setMoving(false);
            }
          }}
          onDelete={async () => {
            if (moveLease.current) return;
            setArtifactTarget(null);
            setFollowUpContext(null);
            artifactTriggerRef.current = null;
            try {
              const result = await workspace.delete(
                activeRecord.metadata.id,
                activeRecord.metadata.revision,
              );
              setRecords(old => old.filter(row => row.metadata.id !== activeRecord.metadata.id));
              if (selectedRef.current === activeRecord.metadata.id) applySelection(null);
              await refresh();
              setStatus(
                result.cleanup === 'cleaned'
                  ? 'Deleted locally.'
                  : 'Record inaccessible. Cleanup pending.',
              );
            } catch {
              setStatus('Delete failed or record changed.');
              throw new Error('DELETE_FAILED');
            }
          }}
        />
        {activeRecord.metadata.kind === 'chat' ? (
          <LocalChat
            workspace={workspace}
            record={activeRecord}
            onChanged={refresh}
            lockEpoch={vaultLockEpoch}
            followUpContext={followUpContext}
            onClearFollowUp={() => setFollowUpContext(null)}
            onBranchSwitch={() => {
              setArtifactTarget(null);
              setFollowUpContext(null);
            }}
            onOpenWorkspace={(turnId, blockId, triggerEl) => {
              if (activeRecord.metadata.policy.storage !== 'NORMAL') return;
              artifactTriggerRef.current = triggerEl;
              setInspectorOpen(false);
              setArtifactTarget({
                threadId: activeRecord.metadata.id,
                revision: activeRecord.metadata.revision,
                turnId,
                blockId,
              });
            }}
          />
        ) : (
          <LocalRecordEditor
            workspace={workspace}
            record={activeRecord}
            onChanged={refresh}
            lockEpoch={vaultLockEpoch}
          />
        )}
        {activeRecord.metadata.kind === 'document' && (
          <AttachmentPanel workspace={workspace} record={activeRecord} onChanged={refresh} />
        )}
        {activeRecord.metadata.kind === 'dataset' && (
          <CsvAttachmentPanel
            workspace={workspace}
            id={activeRecord.metadata.id}
            revision={activeRecord.metadata.revision}
            kind="dataset"
            mime={activeRecord.payload.mime}
          />
        )}
        <LocalRecordPolicy
          workspace={workspace}
          record={activeRecord}
          onChanged={refresh}
          lockEpoch={vaultLockEpoch}
        />
      </div>
    );
  };

  const noteRecords = records.filter(r => r.metadata.kind === 'note');
  const analyticsRecords = records.filter(
    r =>
      r.metadata.kind === 'dataset' ||
      (r.metadata.kind === 'document' && isSpreadsheetMime(r.payload.mime)),
  );
  const knowledgeRecords = records.filter(r => r.metadata.kind !== 'chat');
  const vaultUnlocked = Boolean(vaultSnap?.unlocked && !vaultSnap?.pending);
  const inspectorTarget =
    section === 'chats' && activeItem?.metadata.kind === 'chat'
      ? {
          id: activeItem.metadata.id,
          revision: activeItem.metadata.revision,
          lockEpoch: vaultLockEpoch,
        }
      : null;

  useEffect(() => {
    setArtifactTarget(null);
    setFollowUpContext(null);
    artifactTriggerRef.current = null;
  }, [vaultLockEpoch]);

  useEffect(() => {
    if (typeof BroadcastChannel !== 'function') return;
    const invalidate = () => {
      setArtifactTarget(null);
      setFollowUpContext(null);
      setInspectorOpen(false);
      artifactTriggerRef.current = null;
    };
    const knowledgeChannel = new BroadcastChannel('vaultlens:knowledge-changed');
    const policyChannel = new BroadcastChannel('vaultlens:policy-invalidated');
    knowledgeChannel.onmessage = invalidate;
    policyChannel.onmessage = invalidate;
    return () => {
      knowledgeChannel.onmessage = null;
      policyChannel.onmessage = null;
      knowledgeChannel.close();
      policyChannel.close();
    };
  }, []);

  const activeStudioTurn = useMemo(() => {
    if (
      !workspace ||
      section !== 'chats' ||
      !activeItem ||
      activeItem.metadata.kind !== 'chat' ||
      activeItem.metadata.policy.storage !== 'NORMAL' ||
      !artifactTarget ||
      artifactTarget.threadId !== activeItem.metadata.id ||
      artifactTarget.revision !== activeItem.metadata.revision
    ) {
      return null;
    }
    const parsed = threadSchema.safeParse(activeItem.payload.fields);
    if (!parsed.success) return null;
    const turn = parsed.data.turns.find(
      item =>
        item.id === artifactTarget.turnId &&
        item.role === 'assistant' &&
        item.status === 'complete',
    );
    if (!turn?.blocks?.some(block => block.blockId === artifactTarget.blockId)) {
      return null;
    }
    return turn;
  }, [workspace, section, activeItem, artifactTarget]);

  const closeArtifactStudio = useCallback(() => {
    setArtifactTarget(null);
  }, []);

  const handleInspectorOpenChange = useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setArtifactTarget(null);
    }
    setInspectorOpen(nextOpen);
  }, []);

  const renderRecordList = (
    items: readonly NormalRecord[],
    listLabel: string,
    fallbackTitle: string,
  ) => (
    <ul className="vl-record-list" aria-label={listLabel}>
      {items.map(r => (
        <KnowledgeRecordCard
          key={r.metadata.id}
          title={r.payload.title}
          fallbackTitle={fallbackTitle}
          kind={r.metadata.kind}
          revision={r.metadata.revision}
          egress={r.metadata.policy.egress}
          tags={r.payload.tags}
          excerpt={recordExcerpt(r)}
          updatedAt={r.metadata.updatedAt}
          selected={selected === r.metadata.id}
          onSelect={() => selectRecord(r.metadata.id)}
        />
      ))}
    </ul>
  );

  return (
    <WorkspaceFrame
      workspace={workspace}
      vault={vault}
      activeSection={section}
      onSelectSection={switchSection}
      onNewChat={workspace ? requestNewChat : undefined}
      newChatDisabled={!workspace || moving}
      onSearch={() => switchSection('knowledge')}
      vaultUnlocked={vaultUnlocked}
      onLockVault={vault ? () => vault.lock() : undefined}
      inspectorTarget={inspectorTarget}
      inspectorOpen={inspectorOpen}
      onInspectorOpenChange={handleInspectorOpenChange}
      rightSlotResizable={Boolean(activeStudioTurn && artifactTarget)}
      rightSlotLabel={activeStudioTurn && artifactTarget ? 'Artifact workspace' : undefined}
      onCloseRightSlot={closeArtifactStudio}
      rightSlot={
        workspace && activeItem && activeStudioTurn && artifactTarget ? (
          <ArtifactWorkspace
            key={`${activeItem.metadata.id}:${activeItem.metadata.revision}:${activeStudioTurn.id}:${vaultLockEpoch}`}
            workspace={workspace}
            threadId={activeItem.metadata.id}
            revision={activeItem.metadata.revision}
            turn={activeStudioTurn}
            activeBlockId={artifactTarget.blockId}
            onSelectBlock={blockId =>
              setArtifactTarget(prev => (prev ? { ...prev, blockId } : null))
            }
            onClose={closeArtifactStudio}
            onChanged={refresh}
            lockEpoch={vaultLockEpoch}
            storagePolicy={activeItem.metadata.policy.storage}
            returnFocusRef={artifactTriggerRef}
            onAskFollowUp={setFollowUpContext}
          />
        ) : undefined
      }
      sidebarBody={
        <ChatSidebar
          records={records}
          selected={selected}
          onSelect={id => selectRecord(id)}
        />
      }
    >
      <section
        aria-label="Local knowledge"
        className="vl-section"
        data-vault-lock-epoch={vaultLockEpoch}
      >
        <p role="status">{status}</p>
        {!workspace && section === 'chats' && (
          <WorkspaceWelcome
            loading={!storageError}
            storageError={storageError}
            onAskKnowledge={requestNewChat}
            onExploreDocument={() => switchSection('knowledge')}
            onAnalyzeSpreadsheet={() => switchSection('analytics')}
            onCaptureKnowledge={() => switchSection('knowledge')}
          />
        )}
        {workspace && (
          <>
            {section === 'chats' && (
              <section id="workspace-chats" aria-label="Chats workspace" className="vl-section">
                {activeItem ? (
                  renderSelectedDetails(activeItem)
                ) : (
                  <WorkspaceWelcome
                    workspace={workspace}
                    storageError={storageError}
                    busy={moving}
                    onAskKnowledge={requestNewChat}
                    onExploreDocument={() => switchSection('knowledge')}
                    onAnalyzeSpreadsheet={() => switchSection('analytics')}
                    onCaptureKnowledge={() => switchSection('knowledge')}
                  />
                )}
              </section>
            )}

            {section === 'knowledge' && (
              <section
                id="workspace-knowledge"
                aria-label="Knowledge workspace"
                className="vl-section"
              >
                <h2>Knowledge</h2>
                <KnowledgeCapture
                  onCapture={async input => {
                    const result = await workspace.capture(input);
                    await refresh();
                    if (result.index !== 'READY') setStatus('Saved locally. Indexing pending.');
                  }}
                />
                <KnowledgeBrowser
                  query={query}
                  filters={filters}
                  onQuery={value => {
                    searchGeneration.current++;
                    setSearchView(null);
                    setQuery(value);
                  }}
                  onFilters={value => {
                    searchGeneration.current++;
                    setSearchView(null);
                    applySelection(null);
                    setFilters(value);
                  }}
                  onSearch={() => void search()}
                  onReset={() => {
                    setQuery('');
                    setFilters(defaultBrowserFilters);
                    void refresh();
                  }}
                />
                {recoveryAttention ? (
                  <UiBanner
                    tone="warning"
                    message="Local cleanup or index recovery has pending work."
                    action={
                      <UiButton variant="outline" onClick={() => switchSection('settings')}>
                        Open Storage &amp; maintenance
                      </UiButton>
                    }
                  />
                ) : null}
                {listPartial && !searchView ? (
                  <UiBanner
                    tone="info"
                    message="Showing a bounded subset of saved records on this device."
                  />
                ) : null}
                {searchView ? (
                  <LocalSearchResults
                    view={searchView}
                    selectedId={selected}
                    records={records}
                    onOpen={hit => void openSearchHit(hit)}
                  />
                ) : knowledgeRecords.length === 0 ? (
                  <UiEmptyState
                    icon="document"
                    title="No saved knowledge yet"
                    description="Capture a note, fact, receipt, event, or document locally on this device."
                  />
                ) : (
                  renderRecordList(knowledgeRecords, 'Knowledge records', 'Untitled')
                )}
                {activeItem && renderSelectedDetails(activeItem)}
              </section>
            )}

            {section === 'vault' && (
              <section id="workspace-vault" aria-label="Vault workspace" className="vl-section">
                <VaultPanel
                  workspace={workspace}
                  onChanged={refresh}
                  onLock={() => {
                    const snap = vault?.snapshot();
                    if (snap && !snap.unlocked) {
                      const lockKey = `${snap.generation}:${snap.unlocked}`;
                      if (lastLockStateRef.current !== lockKey) {
                        lastLockStateRef.current = lockKey;
                        onVaultLock();
                      }
                    }
                  }}
                />
              </section>
            )}

            {section === 'notes' && (
              <section id="workspace-notes" aria-label="Notes workspace" className="vl-section">
                <div className="vl-knowledge-section-header">
                  <h2>Notes</h2>
                  <UiButton
                    variant="primary"
                    icon={noteCaptureOpen ? 'close' : 'plus'}
                    onClick={() => setNoteCaptureOpen(open => !open)}
                  >
                    {noteCaptureOpen ? 'Close note capture' : 'New note'}
                  </UiButton>
                </div>
                {noteCaptureOpen ? (
                  <KnowledgeCapture
                    onCapture={async input => {
                      const result = await workspace.capture(input);
                      await refresh();
                      setNoteCaptureOpen(false);
                      if (result.index !== 'READY') setStatus('Saved locally. Indexing pending.');
                    }}
                  />
                ) : null}
                {listPartial ? (
                  <UiBanner
                    tone="info"
                    message="Showing a bounded subset of saved records on this device."
                  />
                ) : null}
                {noteRecords.length === 0 ? (
                  <UiEmptyState
                    icon="note"
                    title="No saved notes."
                    description="Create a Markdown note locally or save an assistant response as a note."
                    primaryAction={
                      !noteCaptureOpen ? (
                        <UiButton
                          variant="primary"
                          icon="plus"
                          onClick={() => setNoteCaptureOpen(true)}
                        >
                          New note
                        </UiButton>
                      ) : undefined
                    }
                  />
                ) : (
                  renderRecordList(noteRecords, 'Saved notes', 'Untitled note')
                )}
                {activeItem && renderSelectedDetails(activeItem)}
              </section>
            )}

            {section === 'analytics' && (
              <section
                id="workspace-analytics"
                aria-label="Analytics workspace"
                className="vl-section"
              >
                <div className="vl-analytics-header">
                  <h2>Analytics</h2>
                  <UiStatusPill
                    tone={workspace.attachmentAvailable('analytics') ? 'privacy' : 'warning'}
                    icon={workspace.attachmentAvailable('analytics') ? 'shield' : 'warning'}
                    label={
                      workspace.attachmentAvailable('analytics')
                        ? 'Local analytics ready'
                        : 'Analytics engine unverified'
                    }
                  />
                </div>
                {listPartial ? (
                  <UiBanner
                    tone="info"
                    message="Showing a bounded subset of saved records on this device."
                  />
                ) : null}
                {analyticsRecords.length === 0 ? (
                  <UiEmptyState
                    icon="chart"
                    title="No spreadsheets or datasets available yet."
                    description="Import a CSV or Excel workbook in Knowledge to analyze it deterministically."
                    primaryAction={
                      <UiButton
                        variant="primary"
                        icon="plus"
                        onClick={() => switchSection('knowledge')}
                      >
                        Import CSV or workbook
                      </UiButton>
                    }
                  />
                ) : (
                  renderRecordList(analyticsRecords, 'Analytics datasets', 'Untitled dataset')
                )}
                {activeItem && renderSelectedDetails(activeItem)}
              </section>
            )}

            {section === 'settings' && (
              <section id="workspace-settings" aria-label="Settings workspace" className="vl-section">
                <Settings
                  workspace={workspace}
                  selected={item ?? null}
                  lockEpoch={vaultLockEpoch}
                  onChanged={refresh}
                />
              </section>
            )}
          </>
        )}

        <UiDialog
          open={pendingNav !== null}
          onClose={() => {
            if (!cancellingNav) setPendingNav(null);
          }}
          title={moveLease.current ? 'Vault move in progress' : 'Cancel active operation?'}
          description={
            moveLease.current
              ? 'Wait for the current encrypted Vault move to settle before leaving this view.'
              : 'An active local AI response, cloud review, or model setup is still running.'
          }
          closeDisabled={cancellingNav}
          footer={
            <>
              <UiButton
                variant="outline"
                disabled={cancellingNav}
                onClick={() => setPendingNav(null)}
              >
                Stay here
              </UiButton>
              {!moveLease.current ? (
                <UiButton
                  variant="destructive"
                  destructiveTone="solid"
                  busy={cancellingNav}
                  onClick={() => void confirmCancelAndNavigate()}
                >
                  Cancel operation and switch
                </UiButton>
              ) : null}
            </>
          }
        >
          <p>
            {moveLease.current
              ? 'Leaving mid-transition is paused until the local transition finishes.'
              : 'Switching views will cancel the active local or cloud session and return to Device Only before unmounting.'}
          </p>
        </UiDialog>
      </section>
    </WorkspaceFrame>
  );
}
