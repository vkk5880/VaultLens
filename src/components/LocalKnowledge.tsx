import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CaptureInput } from '../core/knowledge/capture';
import { threadSchema, type NormalRecord } from '../core/storage/schema';
import type { WorkspaceRelease } from '../core/knowledge/local-workspace';
import { LocalWorkspace } from '../core/knowledge/local-workspace';
import type { VaultWorkspace } from '../core/knowledge/vault-workspace';
import {
  ArtifactWorkspace,
  type ArtifactFollowUpContext,
} from './ArtifactWorkspace';
import { RecordActions } from './RecordActions';
import { VaultPanel, type VaultAskTarget } from './VaultPanel';
import { Settings, type SettingsSectionId, type ThemeOption } from './Settings';
import type { ComposerMode } from '../core/ai/route-policy';
import {
  FirstTimeSetupModal,
  SETUP_PREFERENCES_STORAGE_KEY,
  readSetupPreferences,
  useSetupPreferences,
  writeSetupPreferences,
} from './OnboardingWizard';
import {
  KnowledgeBrowser,
  browserQuery,
  defaultBrowserFilters,
  getBrowserDateRangeError,
  hasActiveBrowserFilters,
  parseBrowserTags,
  type BrowserFilters,
} from './KnowledgeBrowser';
import { ChatSidebar } from './ChatSidebar';
import {
  KnowledgeCapture,
  type CaptureSharingSelection,
  type ManualKnowledgeKind,
} from './KnowledgeCapture';
import {
  LocalRecordEditor,
  isBlankOrDefaultNoteTitle,
  resolveAutoNoteTitle,
  suggestSmartTitle,
  type RecordEditorDraft,
} from './LocalRecordEditor';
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
import { SourceNavigationContext, closeAllSourceViewers } from './SourceViewer';
import { UiButton } from './UiButton';
import { UiBanner, UiEmptyState } from './UiFeedback';
import { UiDialog } from './UiOverlay';
import { UiChip, UiStatusPill } from './UiStatus';
import { WorkspaceFrame, type WorkspaceSection } from './WorkspaceFrame';
import './analytics.css';
import './knowledge.css';

type VaultSnapshot = ReturnType<VaultWorkspace['snapshot']>;

type PendingNavigation =
  | { kind: 'section'; section: WorkspaceSection }
  | { kind: 'record'; id: string; record?: NormalRecord | undefined }
  | { kind: 'new-chat' }
  | { kind: 'new-note' }
  | { kind: 'context-chat'; records: readonly NormalRecord[] };

interface ArtifactStudioTarget {
  threadId: string;
  revision: number;
  turnId: string;
  blockId: string;
}

const MAX_CHAT_CONTEXT_RECORDS = 8;
const MAX_CONTEXT_RECORD_EXCERPT_CHARS = 1200;
const MAX_CHAT_CONTEXT_SEED_CHARS = 8000;

function isSetupSuppressedInRawStorage(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const raw = window.localStorage.getItem(SETUP_PREFERENCES_STORAGE_KEY);
    if (!raw) return false;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    const obj = parsed as Record<string, unknown>;
    return Boolean(
      obj.completed === true ||
        obj.dismissed === true ||
        obj.skipped === true ||
        obj.onboarded === true ||
        obj.setupCompleted === true ||
        obj.done === true,
    );
  } catch {
    return false;
  }
}

function isSpreadsheetMime(mime: string | null): boolean {
  return mime === 'text/csv' || (mime?.endsWith('spreadsheetml.sheet') ?? false);
}

function recordBodyText(record: NormalRecord): string {
  const fields = record.payload.fields as { text?: unknown; value?: unknown };
  if (typeof fields.text === 'string' && fields.text.trim()) {
    return fields.text.trim();
  }
  if (typeof fields.value === 'string' && fields.value.trim()) {
    return fields.value.trim();
  }
  return '';
}

function recordExcerpt(record: NormalRecord): string {
  return recordBodyText(record).slice(0, 240);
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

function matchesLiveBrowserFilters(
  record: NormalRecord,
  query: string,
  filters: BrowserFilters,
): boolean {
  if (filters.kind === 'all') {
    if (record.metadata.kind === 'chat') return false;
  } else if (record.metadata.kind !== filters.kind) {
    return false;
  }

  if (filters.egress !== 'all' && record.metadata.policy.egress !== filters.egress) {
    return false;
  }

  const requiredTags = parseBrowserTags(filters.tag);
  if (requiredTags.length > 0) {
    const normalizedRecordTags = record.payload.tags.map(tag => tag.toLocaleLowerCase());
    if (
      !requiredTags.every(tag => normalizedRecordTags.includes(tag.toLocaleLowerCase()))
    ) {
      return false;
    }
  }

  const dateError = getBrowserDateRangeError(filters.from, filters.before);
  if (!dateError) {
    const updatedMs = Date.parse(record.metadata.updatedAt);
    if (filters.from) {
      const fromMs = Date.parse(`${filters.from}T00:00:00.000Z`);
      if (!Number.isFinite(updatedMs) || updatedMs < fromMs) return false;
    }
    if (filters.before) {
      const beforeMs = Date.parse(`${filters.before}T00:00:00.000Z`);
      if (!Number.isFinite(updatedMs) || updatedMs >= beforeMs) return false;
    }
  }

  const trimmedQuery = query.trim().toLocaleLowerCase();
  if (trimmedQuery) {
    const terms = trimmedQuery.split(/\s+/).filter(Boolean);
    const haystack = [
      record.payload.title,
      record.metadata.kind,
      ...record.payload.tags,
      recordBodyText(record),
    ]
      .join('\n')
      .toLocaleLowerCase();
    if (!terms.every(term => haystack.includes(term))) {
      return false;
    }
  }

  return true;
}

function buildContextChatDraft(selectedRecords: readonly NormalRecord[]): string {
  const sections = selectedRecords.map((record, index) => {
    const title = record.payload.title.trim() || `Untitled ${record.metadata.kind}`;
    const body = recordBodyText(record).slice(0, MAX_CONTEXT_RECORD_EXCERPT_CHARS);
    const tagsLine =
      record.payload.tags.length > 0
        ? `Tags: ${record.payload.tags.map(t => `#${t}`).join(' ')}`
        : '';
    return [
      `[${index + 1}] ${title} (${record.metadata.kind}, rev ${record.metadata.revision})`,
      tagsLine,
      body,
    ]
      .filter(Boolean)
      .join('\n');
  });

  const combined = `Selected local context:\n\n${sections.join('\n\n---\n\n')}\n\nQuestion: `;
  return combined.slice(0, MAX_CHAT_CONTEXT_SEED_CHARS);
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
  const [vaultLockEpoch, setVaultLockEpoch] = useState(0);
  const [recoveryAttention, setRecoveryAttention] = useState(false);
  const [pendingNav, setPendingNav] = useState<PendingNavigation | null>(null);
  const [cancellingNav, setCancellingNav] = useState(false);
  const [artifactTarget, setArtifactTarget] = useState<ArtifactStudioTarget | null>(null);
  const [followUpContext, setFollowUpContext] = useState<ArtifactFollowUpContext | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [contextIds, setContextIds] = useState<string[]>([]);
  const [unsavedDrafts, setUnsavedDrafts] = useState<Record<string, RecordEditorDraft>>({});
  const [creatingNote, setCreatingNote] = useState(false);
  const [newNoteDraftOpen, setNewNoteDraftOpen] = useState(false);
  const [ephemeralChatKey, setEphemeralChatKey] = useState(0);
  const [chatSessionKey, setChatSessionKey] = useState(0);
  const [ephemeralSeed, setEphemeralSeed] = useState<{
    readonly draft: string;
    readonly mode?: ComposerMode | undefined;
    readonly cloudVaultTarget?: VaultAskTarget | null | undefined;
  } | null>(null);
  const [focusComposerTick, setFocusComposerTick] = useState(0);
  const pendingFocusComposerRef = useRef(false);
  const [captureDefaultKind, setCaptureDefaultKind] = useState<ManualKnowledgeKind>('note');
  const [theme, setTheme] = useState<ThemeOption>('system');
  const [settingsInitialSection, setSettingsInitialSection] =
    useState<SettingsSectionId>('general');
  const setupPrefs = useSetupPreferences();
  const [setupSuppressedForSession, setSetupSuppressedForSession] = useState(
    () =>
      setupPrefs.completed ||
      setupPrefs.dismissed ||
      isSetupSuppressedInRawStorage(),
  );
  const artifactTriggerRef = useRef<HTMLElement | null>(null);
  const pendingCreatedChatIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (
      !setupSuppressedForSession &&
      (setupPrefs.completed ||
        setupPrefs.dismissed ||
        records.length > 0 ||
        selected !== null ||
        pendingCreatedChatIdRef.current !== null ||
        (workspace !== null && workspace.chatAIIdle === false) ||
        isSetupSuppressedInRawStorage())
    ) {
      setSetupSuppressedForSession(true);
    }
  }, [
    setupSuppressedForSession,
    setupPrefs.completed,
    setupPrefs.dismissed,
    records.length,
    selected,
    workspace,
  ]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    root.style.colorScheme = theme === 'system' ? 'light dark' : theme;
    if (theme === 'system') {
      delete root.dataset.theme;
    } else {
      root.dataset.theme = theme;
    }
  }, [theme]);

  const lastVaultUnlockedRef = useRef<boolean | null>(null);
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

  const applySelection = useCallback(
    (id: string | null, explicitRecord?: NormalRecord, preserveChatSession = false) => {
      closeAllSourceViewers();
      const prevId = selectedRef.current;
      selectedRef.current = id;
      setSelected(id);
      if (!preserveChatSession && id !== prevId) {
        setChatSessionKey(key => key + 1);
      }
      if (id) {
        setNewNoteDraftOpen(false);
      }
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
    },
    [],
  );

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
      closeAllSourceViewers();
      searchGeneration.current++;
      setSearchView(null);
      setArtifactTarget(null);
      setFollowUpContext(null);
      artifactTriggerRef.current = null;
      if (nextSection !== 'notes') {
        setNewNoteDraftOpen(false);
      }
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

  const handleSelectSection = useCallback(
    (nextSection: WorkspaceSection) => {
      if (nextSection === 'settings') {
        setSettingsInitialSection('general');
      }
      switchSection(nextSection);
    },
    [switchSection],
  );

  const openAccountSettings = useCallback(() => {
    setSettingsInitialSection('account');
    switchSection('settings');
  }, [switchSection]);

  const refresh = useCallback(async () => {
    const w = current.current;
    if (!w) return;
    const ticket = ++generation.current;
    searchGeneration.current++;
    setSearchView(null);
    for (let attempt = 0; attempt < 3; attempt++) {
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

        // Prune context selections and stale drafts for removed or externally updated records.
        const byId = new Map(next.map(row => [row.metadata.id, row]));
        setContextIds(prev => prev.filter(id => byId.has(id)));
        setUnsavedDrafts(prev => {
          let changed = false;
          const filtered: Record<string, RecordEditorDraft> = {};
          for (const [id, draft] of Object.entries(prev)) {
            const match = byId.get(id);
            if (match && match.metadata.revision === draft.baseRevision) {
              filtered[id] = draft;
            } else {
              changed = true;
            }
          }
          return changed ? filtered : prev;
        });

        if (selectedRef.current && !byId.has(selectedRef.current)) {
          applySelection(null);
        }
        setStatus(
          result.partial ? 'Showing a bounded subset of saved records.' : 'Local storage ready.',
        );
        return;
      } catch (error) {
        if (
          attempt < 2 &&
          error instanceof Error &&
          error.message === 'STALE_OPERATION' &&
          ticket === generation.current &&
          current.current === w
        ) {
          continue;
        }
        if (ticket === generation.current && current.current === w) {
          recordsRef.current = [];
          setRecords([]);
          setListPartial(false);
          setContextIds([]);
          setUnsavedDrafts({});
          applySelection(null);
          const message = 'Storage unavailable or changed. Reload to retry.';
          setStorageError(message);
          setStatus(message);
        }
        return;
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
    lastVaultUnlockedRef.current = null;
    recordsRef.current = [];
    setRecords([]);
    setContextIds([]);
    setUnsavedDrafts({});
    applySelection(null);
    setSearchView(null);
    setPendingNav(null);
    vaultBootingRef.current = false;

    void LocalWorkspace.open(
      () => {
        if (!disposed) {
          closeAllSourceViewers();
          searchGeneration.current++;
          setSearchView(null);
          setArtifactTarget(null);
          setFollowUpContext(null);
          artifactTriggerRef.current = null;
          setUnsavedDrafts({});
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
      const wasUnlocked = lastVaultUnlockedRef.current;
      lastVaultUnlockedRef.current = next.unlocked;
      if (wasUnlocked === true && !next.unlocked) {
        onVaultLock();
      }
    };
    syncVaultSnapshot();
    return vault.subscribe(syncVaultSnapshot);
  }, [vault, onVaultLock]);

  const focusChatsComposer = useCallback(() => {
    pendingFocusComposerRef.current = true;
    setFocusComposerTick(tick => tick + 1);
  }, []);

  useEffect(() => {
    if (!pendingFocusComposerRef.current || section !== 'chats' || selected !== null) {
      return;
    }
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      pendingFocusComposerRef.current = false;
      return;
    }
    let cancelled = false;
    let observer: MutationObserver | null = null;
    let rafId: number | undefined;

    const cleanup = () => {
      if (observer) {
        observer.disconnect();
        observer = null;
      }
      if (rafId !== undefined && typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(rafId);
        rafId = undefined;
      }
    };

    const tryFocus = (): boolean => {
      if (cancelled || !pendingFocusComposerRef.current) return true;
      const textarea = document.querySelector<HTMLTextAreaElement>(
        '#workspace-chats textarea',
      );
      if (textarea && !textarea.disabled) {
        textarea.focus();
        pendingFocusComposerRef.current = false;
        cleanup();
        return true;
      }
      return false;
    };

    if (!tryFocus()) {
      const root = document.getElementById('workspace-chats') ?? document.body;
      if (typeof MutationObserver === 'function' && root) {
        observer = new MutationObserver(() => {
          tryFocus();
        });
        observer.observe(root, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['disabled'],
        });
      }
      if (typeof window.requestAnimationFrame === 'function') {
        rafId = window.requestAnimationFrame(() => {
          tryFocus();
        });
      }
    }

    return () => {
      cancelled = true;
      cleanup();
    };
  }, [focusComposerTick, section, selected, ephemeralChatKey, workspace]);

  const resetToEphemeralChat = useCallback(() => {
    closeAllSourceViewers();
    searchGeneration.current++;
    setSearchView(null);
    pendingCreatedChatIdRef.current = null;
    setEphemeralSeed(null);
    applySelection(null, undefined, true);
    sectionRef.current = 'chats';
    setSection('chats');
    setEphemeralChatKey(key => key + 1);
    setChatSessionKey(key => key + 1);
    focusChatsComposer();
  }, [applySelection, focusChatsComposer]);

  const handleAskVaultLocalAI = useCallback(
    (target: VaultAskTarget) => {
      closeAllSourceViewers();
      searchGeneration.current++;
      setSearchView(null);
      pendingCreatedChatIdRef.current = null;
      setEphemeralSeed({
        draft: `Based on my protected note "${target.title}", `,
      });
      applySelection(null, undefined, true);
      sectionRef.current = 'chats';
      setSection('chats');
      setEphemeralChatKey(key => key + 1);
      setChatSessionKey(key => key + 1);
      focusChatsComposer();
    },
    [applySelection, focusChatsComposer],
  );

  const handleAskVaultCloudAI = useCallback(
    (target: VaultAskTarget) => {
      if (target.kind === 'secret') return;
      closeAllSourceViewers();
      searchGeneration.current++;
      setSearchView(null);
      pendingCreatedChatIdRef.current = null;
      setEphemeralSeed({
        draft: `Based on my protected note "${target.title}", `,
        mode: 'cloud-only',
        cloudVaultTarget: target,
      });
      applySelection(null, undefined, true);
      sectionRef.current = 'chats';
      setSection('chats');
      setEphemeralChatKey(key => key + 1);
      setChatSessionKey(key => key + 1);
    },
    [applySelection],
  );

  const requestNewChat = useCallback(() => {
    if (!current.current) return;
    if (hasActiveOperation()) {
      setPendingNav({ kind: 'new-chat' });
      return;
    }
    resetToEphemeralChat();
  }, [hasActiveOperation, resetToEphemeralChat]);

  const openNewNoteDraft = useCallback(() => {
    closeAllSourceViewers();
    searchGeneration.current++;
    setSearchView(null);
    applySelection(null);
    sectionRef.current = 'notes';
    setSection('notes');
    setNewNoteDraftOpen(true);
  }, [applySelection]);

  const saveNewNoteDraft = useCallback(
    async ({ title, text, tags }: { title: string; text: string; tags: string[] }) => {
      const w = current.current;
      if (!w || creatingNote) return;
      setCreatingNote(true);
      try {
        const { autoNameNotesAndChats } = readSetupPreferences();
        const resolvedTitle = isBlankOrDefaultNoteTitle(title)
          ? autoNameNotesAndChats
            ? await resolveAutoNoteTitle(w, text, 'note', 'Untitled note')
            : title.trim() || 'Untitled note'
          : title;
        const result = await w.capture({
          kind: 'note',
          title: resolvedTitle,
          tags,
          fields: { text },
        });
        await refresh();
        if (current.current === w) {
          let created = recordsRef.current.find(r => r.metadata.id === result.receipt.id);
          if (!created && typeof w.read === 'function') {
            created = (await w.read(result.receipt.id)) ?? undefined;
            if (created && !recordsRef.current.some(r => r.metadata.id === created!.metadata.id)) {
              const next = [...recordsRef.current, created];
              recordsRef.current = next;
              setRecords(next);
            }
          }
          setNewNoteDraftOpen(false);
          applySelection(result.receipt.id, created);
          setStatus(
            result.index !== 'READY'
              ? 'New note saved locally. Indexing pending.'
              : 'New note saved locally.',
          );
        }
      } catch {
        setStatus('Unable to save note.');
        throw new Error('SAVE_NOTE_FAILED');
      } finally {
        setCreatingNote(false);
      }
    },
    [applySelection, creatingNote, refresh],
  );

  const requestNewNote = useCallback(() => {
    if (!current.current || creatingNote) return;
    if (hasActiveOperation()) {
      setPendingNav({ kind: 'new-note' });
      return;
    }
    openNewNoteDraft();
  }, [creatingNote, hasActiveOperation, openNewNoteDraft]);

  const startChatWithContext = useCallback(
    async (selectedRecords: readonly NormalRecord[]) => {
      const w = current.current;
      if (!w || selectedRecords.length === 0) return;
      try {
        const firstTitle = selectedRecords[0]?.payload.title.trim();
        const chatTitle =
          selectedRecords.length === 1 && firstTitle
            ? `About: ${firstTitle.slice(0, 80)}`
            : `Context chat (${selectedRecords.length} records)`;
        const receipt = await w.newChat(chatTitle);
        const seedDraft = buildContextChatDraft(selectedRecords);
        if (typeof w.draft === 'function') {
          await w.draft(receipt.id, receipt.revision, seedDraft).catch(() => {});
        }
        setContextIds([]);
        await refresh();
        if (current.current === w) {
          const created = recordsRef.current.find(r => r.metadata.id === receipt.id);
          applySelection(receipt.id, created);
          setStatus('Chat started with selected local context.');
        }
      } catch {
        setStatus('Unable to start chat with selected context.');
      }
    },
    [applySelection, refresh],
  );

  const requestChatWithContext = useCallback(
    (selectedRecords: readonly NormalRecord[]) => {
      if (!current.current || selectedRecords.length === 0) return;
      if (hasActiveOperation()) {
        setPendingNav({ kind: 'context-chat', records: selectedRecords });
        return;
      }
      void startChatWithContext(selectedRecords);
    },
    [hasActiveOperation, startChatWithContext],
  );

  const openSourceRecordById = useCallback(
    async (recordId: string) => {
      const w = current.current;
      if (!w) return;
      const existing = recordsRef.current.find(r => r.metadata.id === recordId);
      if (existing) {
        selectRecord(existing.metadata.id, existing);
        return;
      }
      try {
        const loaded = await w.read(recordId);
        if (current.current !== w || !loaded) {
          setStatus('Referenced record is unavailable.');
          return;
        }
        setRecords(previous => {
          const next = [...previous.filter(r => r.metadata.id !== loaded.metadata.id), loaded];
          recordsRef.current = next;
          return next;
        });
        selectRecord(loaded.metadata.id, loaded);
      } catch {
        setStatus('Referenced record is unavailable.');
      }
    },
    [selectRecord],
  );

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
        resetToEphemeralChat();
      } else if (target.kind === 'new-note') {
        openNewNoteDraft();
      } else if (target.kind === 'context-chat') {
        await startChatWithContext(target.records);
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
    if (
      !workspace ||
      !itemId ||
      itemRevision === undefined ||
      typeof workspace.recordPrivacyStatus !== 'function'
    ) {
      return;
    }
    let active = true;
    let reading = false;
    let staleRefreshed = false;
    const inspect = async () => {
      if (reading) return;
      reading = true;
      try {
        const state = await workspace.recordPrivacyStatus(itemId, itemRevision);
        if (active) setPrivacy({ id: itemId, revision: itemRevision, ...state });
      } catch {
        if (active) {
          setPrivacy(null);
          if (!staleRefreshed) {
            staleRefreshed = true;
            void refresh();
          }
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
  }, [workspace, itemId, itemRevision, vaultLockEpoch, vaultSnap?.unlocked, refresh]);

  const selectedPrivacy =
    privacy?.id === itemId && privacy?.revision === itemRevision ? privacy : null;

  async function search(
    nextQuery = query,
    nextFilters = filters,
  ) {
    if (!workspace || current.current !== workspace) return;
    if (getBrowserDateRangeError(nextFilters.from, nextFilters.before)) return;
    const ticket = ++searchGeneration.current;
    setSearchView(null);
    applySelection(null);
    try {
      const result = await workspace.search(browserQuery(nextQuery, nextFilters));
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

  const toggleContextRecord = useCallback((id: string) => {
    setContextIds(prev => {
      if (prev.includes(id)) {
        return prev.filter(item => item !== id);
      }
      if (prev.length >= MAX_CHAT_CONTEXT_RECORDS) {
        setStatus(`Select up to ${MAX_CHAT_CONTEXT_RECORDS} records for chat context.`);
        return prev;
      }
      return [...prev, id];
    });
  }, []);

  const updateRecordDraft = useCallback(
    (id: string, draft: RecordEditorDraft | null) => {
      setUnsavedDrafts(prev => {
        const existing = prev[id];
        if (draft === null) {
          if (!existing) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        }
        if (
          existing &&
          existing.baseRevision === draft.baseRevision &&
          existing.title === draft.title &&
          existing.text === draft.text &&
          existing.tags === draft.tags
        ) {
          return prev;
        }
        return { ...prev, [id]: draft };
      });
    },
    [],
  );

  const activeItem =
    item && sectionForRecord(item, section) === section ? item : undefined;

  const renderSelectedDetails = (activeRecord: NormalRecord) => {
    if (!workspace) return null;
    const savedDraft = unsavedDrafts[activeRecord.metadata.id];
    const matchingDraft =
      savedDraft && savedDraft.baseRevision === activeRecord.metadata.revision
        ? savedDraft
        : undefined;

    return (
      <div key={activeRecord.metadata.id} className="vl-section">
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
          onAskInChat={
            activeRecord.metadata.kind !== 'chat'
              ? () => requestChatWithContext([activeRecord])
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
              setContextIds(old => old.filter(id => id !== activeRecord.metadata.id));
              updateRecordDraft(activeRecord.metadata.id, null);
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
              setContextIds(old => old.filter(id => id !== activeRecord.metadata.id));
              updateRecordDraft(activeRecord.metadata.id, null);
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
            hideInspector={inspectorOpen}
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
            savedDraft={matchingDraft}
            onDraftChange={draft => updateRecordDraft(activeRecord.metadata.id, draft)}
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

  const noteRecords = useMemo(
    () => records.filter(r => r.metadata.kind === 'note'),
    [records],
  );
  const analyticsRecords = useMemo(
    () =>
      records.filter(
        r =>
          r.metadata.kind === 'dataset' ||
          (r.metadata.kind === 'document' && isSpreadsheetMime(r.payload.mime)),
      ),
    [records],
  );
  const knowledgeRecords = useMemo(
    () => records.filter(r => r.metadata.kind !== 'chat'),
    [records],
  );
  const filteredKnowledgeRecords = useMemo(
    () => records.filter(r => matchesLiveBrowserFilters(r, query, filters)),
    [records, query, filters],
  );
  const availableTags = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of knowledgeRecords) {
      for (const rawTag of r.payload.tags) {
        const tag = rawTag.trim();
        if (tag) counts.set(tag, (counts.get(tag) ?? 0) + 1);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([tag]) => tag);
  }, [knowledgeRecords]);

  const selectedContextSet = useMemo(() => new Set(contextIds), [contextIds]);
  const selectedContextRecords = useMemo(
    () => records.filter(r => selectedContextSet.has(r.metadata.id) && r.metadata.kind !== 'chat'),
    [records, selectedContextSet],
  );
  const unsavedIds = useMemo(() => new Set(Object.keys(unsavedDrafts)), [unsavedDrafts]);
  const hasLiveQueryOrFilters = query.trim().length > 0 || hasActiveBrowserFilters(filters);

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
    closeAllSourceViewers();
    setArtifactTarget(null);
    setFollowUpContext(null);
    setContextIds([]);
    setUnsavedDrafts({});
    setNewNoteDraftOpen(false);
    setEphemeralSeed(null);
    pendingCreatedChatIdRef.current = null;
    artifactTriggerRef.current = null;
    if (!selectedRef.current) {
      setChatSessionKey(key => key + 1);
    }
  }, [vaultLockEpoch]);

  const ephemeralNoteRecord = useMemo<NormalRecord>(() => {
    const now = new Date().toISOString();
    return {
      metadata: {
        schemaVersion: 1,
        id: crypto.randomUUID(),
        profileId: '00000000-0000-4000-8000-000000000000',
        revision: 1,
        kind: 'note',
        policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
        createdAt: now,
        updatedAt: now,
        state: 'active',
        lineage: [],
        origin: 'captured',
      },
      payload: {
        title: '',
        tags: [],
        capturedAt: now,
        mime: null,
        hash: null,
        fields: { text: '' },
      },
    };
  }, [newNoteDraftOpen, vaultLockEpoch]);

  const handleEphemeralChatChanged = useCallback(async () => {
    await refresh();
    const w = current.current;
    const createdId = pendingCreatedChatIdRef.current;
    if (!w || !createdId) return;
    pendingCreatedChatIdRef.current = null;
    let saved = recordsRef.current.find(r => r.metadata.id === createdId);
    if (!saved && typeof w.read === 'function') {
      saved = (await w.read(createdId)) ?? undefined;
      if (saved && !recordsRef.current.some(r => r.metadata.id === saved!.metadata.id)) {
        const next = [...recordsRef.current, saved];
        recordsRef.current = next;
        setRecords(next);
      }
    }
    applySelection(createdId, saved, true);
  }, [applySelection, refresh]);

  const handleKnowledgeCapture = useCallback(
    async (input: CaptureInput, sharing?: CaptureSharingSelection) => {
      const w = current.current;
      if (!w) return;
      const fallbackText =
        typeof (input.fields as { text?: unknown } | null)?.text === 'string'
          ? (input.fields as { text: string }).text
          : suggestSmartTitle(input.title, `Untitled ${input.kind}`);
      const defaultTitle =
        input.kind === 'note' ? 'Untitled note' : `Untitled ${input.kind}`;
      const { autoNameNotesAndChats } = readSetupPreferences();
      const resolvedTitle = isBlankOrDefaultNoteTitle(input.title)
        ? autoNameNotesAndChats
          ? await resolveAutoNoteTitle(w, fallbackText, input.kind, defaultTitle)
          : input.title.trim() || defaultTitle
        : input.title;
      const result = await w.capture({ ...input, title: resolvedTitle });
      let policyWarning = false;
      if (sharing && sharing.egress !== 'NEVER' && typeof w.changePolicy === 'function') {
        try {
          await w.changePolicy(
            result.receipt.id,
            result.receipt.revision,
            1,
            { egress: sharing.egress, sync: sharing.sync },
            {
              confirmed: true,
              independentPublic: sharing.independentPublic,
              ciphertextOptIn: sharing.ciphertextOptIn,
            },
          );
        } catch {
          policyWarning = true;
        }
      }
      await refresh();
      if (current.current === w) {
        const created =
          recordsRef.current.find(r => r.metadata.id === result.receipt.id) ??
          (typeof w.read === 'function'
            ? ((await w.read(result.receipt.id)) ?? undefined)
            : undefined);
        if (created && !recordsRef.current.some(r => r.metadata.id === created.metadata.id)) {
          const next = [...recordsRef.current, created];
          recordsRef.current = next;
          setRecords(next);
        }
        if (input.kind === 'document' && created) {
          applySelection(result.receipt.id, created);
        }
      }
      if (policyWarning) {
        setStatus('Saved locally as Device only, but sharing permission update failed.');
      } else if (sharing?.egress === 'APPROVED_CLOUD') {
        setStatus(
          result.index !== 'READY'
            ? 'Saved locally with Cloud AI allowed. Indexing pending.'
            : 'Saved locally with Cloud AI allowed.',
        );
      } else if (sharing?.egress === 'CIPHERTEXT_ONLY') {
        setStatus(
          result.index !== 'READY'
            ? 'Saved locally with encrypted cloud sync enabled. Indexing pending.'
            : 'Saved locally with encrypted cloud sync enabled.',
        );
      } else {
        setStatus(
          result.index !== 'READY'
            ? 'Saved locally. Indexing pending.'
            : 'Saved locally.',
        );
      }
    },
    [applySelection, refresh],
  );

  useEffect(() => {
    if (typeof BroadcastChannel !== 'function') return;
    const invalidate = () => {
      closeAllSourceViewers();
      setArtifactTarget(null);
      setFollowUpContext(null);
      setInspectorOpen(false);
      artifactTriggerRef.current = null;
    };
    const policyChannel = new BroadcastChannel('vaultlens:policy-invalidated');
    policyChannel.onmessage = invalidate;
    return () => {
      policyChannel.onmessage = null;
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
    allowContextSelection = false,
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
          hasUnsavedDraft={unsavedIds.has(r.metadata.id)}
          contextSelected={allowContextSelection && selectedContextSet.has(r.metadata.id)}
          onToggleContext={
            allowContextSelection && r.metadata.kind !== 'chat'
              ? () => toggleContextRecord(r.metadata.id)
              : undefined
          }
          onSelect={() => selectRecord(r.metadata.id, r)}
        />
      ))}
    </ul>
  );

  return (
    <SourceNavigationContext.Provider value={id => void openSourceRecordById(id)}>
      <WorkspaceFrame
        workspace={workspace}
        vault={vault}
        activeSection={section}
        onSelectSection={handleSelectSection}
        onOpenAccountSettings={openAccountSettings}
        onNewChat={workspace ? requestNewChat : undefined}
        newChatDisabled={!workspace || moving}
        onSearch={() => {
          if (sectionRef.current !== 'knowledge') {
            switchSection('knowledge');
          }
        }}
        vaultUnlocked={vaultUnlocked}
        onLockVault={
          vault
            ? () => {
                if (vault.snapshot().unlocked) return vault.lock();
              }
            : undefined
        }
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
              analyticsResults={workspace.chatAnalyticsResults?.(
                activeItem.metadata.id,
                activeItem.metadata.revision,
              )}
            />
          ) : undefined
        }
        sidebarBody={
          <ChatSidebar
            records={records}
            selected={selected}
            disabled={moving}
            onSelect={id => selectRecord(id)}
            onRename={
              workspace
                ? async (id, revision, title) => {
                    if (moveLease.current || !workspace.chatAIIdle) {
                      throw new Error('BUSY');
                    }
                    await workspace.renameChat(id, revision, title);
                    await refresh();
                    setStatus('Chat title saved locally.');
                  }
                : undefined
            }
            onDelete={
              workspace
                ? async (id, revision) => {
                    if (moveLease.current || !workspace.chatAIIdle) {
                      throw new Error('BUSY');
                    }
                    setArtifactTarget(null);
                    setFollowUpContext(null);
                    artifactTriggerRef.current = null;
                    const result = await workspace.delete(id, revision);
                    setRecords(old => old.filter(row => row.metadata.id !== id));
                    setContextIds(old => old.filter(itemId => itemId !== id));
                    updateRecordDraft(id, null);
                    if (selectedRef.current === id) applySelection(null);
                    await refresh();
                    setStatus(
                      result.cleanup === 'cleaned'
                        ? 'Deleted locally.'
                        : 'Record inaccessible. Cleanup pending.',
                    );
                  }
                : undefined
            }
          />
        }
      >
        <section
          aria-label="Local knowledge"
          className="vl-section"
          data-vault-lock-epoch={vaultLockEpoch}
        >
          <p role="status" className={storageError ? 'vl-status-banner' : 'vl-sr-only'}>
            {status}
          </p>
          {!workspace && (
            <section
              aria-label="Local storage readiness"
              aria-busy={!storageError}
              className="vl-card vl-chat-storage-gate"
            >
              {storageError ? (
                <UiBanner
                  tone="warning"
                  icon="warning"
                  message={storageError}
                  action={
                    <UiButton
                      variant="outline"
                      icon="refresh"
                      onClick={() => {
                        if (typeof window !== 'undefined') {
                          window.location.reload();
                        }
                      }}
                    >
                      Reload workspace
                    </UiButton>
                  }
                />
              ) : (
                <div className="vl-chat-storage-gate__loading">
                  <span className="vl-chat-storage-gate__spinner" aria-hidden="true" />
                  <div className="vl-chat-storage-gate__copy">
                    <h2 className="vl-heading-card">Preparing local storage…</h2>
                    <p className="vl-text-meta">
                      Opening IndexedDB workspace so chats and notes can be saved locally.
                    </p>
                    <div
                      className="vl-chat-storage-gate__progress"
                      role="progressbar"
                      aria-label="Opening local storage"
                    >
                      <span className="vl-chat-storage-gate__progress-bar" />
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}
          {workspace && (
            <>
              {section === 'chats' && (
                <section id="workspace-chats" aria-label="Chats workspace" className="vl-section">
                  {activeItem && activeItem.metadata.kind !== 'chat' ? (
                    renderSelectedDetails(activeItem)
                  ) : (
                    <LocalChat
                      key={`chat-session-${chatSessionKey}`}
                      ephemeral={!activeItem}
                      ephemeralKey={ephemeralChatKey}
                      initialDraft={!activeItem ? ephemeralSeed?.draft : undefined}
                      initialMode={!activeItem ? ephemeralSeed?.mode : undefined}
                      initialCloudVaultTarget={
                        !activeItem ? (ephemeralSeed?.cloudVaultTarget ?? null) : null
                      }
                      workspace={workspace}
                      record={activeItem}
                      defaultEgressPolicy={setupPrefs.defaultEgress}
                      defaultSyncPolicy={setupPrefs.defaultSync}
                      onChanged={activeItem ? refresh : handleEphemeralChatChanged}
                      onSelectCreatedThread={created => {
                        pendingCreatedChatIdRef.current = created.metadata.id;
                        setSetupSuppressedForSession(true);
                      }}
                      lockEpoch={vaultLockEpoch}
                      hideInspector
                      followUpContext={activeItem ? followUpContext : null}
                      onClearFollowUp={() => setFollowUpContext(null)}
                      onBranchSwitch={() => {
                        setArtifactTarget(null);
                        setFollowUpContext(null);
                      }}
                      onOpenWorkspace={(turnId, blockId, triggerEl) => {
                        if (activeItem) {
                          if (activeItem.metadata.policy.storage !== 'NORMAL') return;
                          artifactTriggerRef.current = triggerEl;
                          setInspectorOpen(false);
                          setArtifactTarget({
                            threadId: activeItem.metadata.id,
                            revision: activeItem.metadata.revision,
                            turnId,
                            blockId,
                          });
                          return;
                        }
                        const targetId = pendingCreatedChatIdRef.current;
                        if (!targetId) return;
                        artifactTriggerRef.current = triggerEl;
                        setInspectorOpen(false);
                        setArtifactTarget({
                          threadId: targetId,
                          revision: 1,
                          turnId,
                          blockId,
                        });
                      }}
                      onRenameChat={
                        activeItem
                          ? async title => {
                              if (moveLease.current || !workspace.chatAIIdle) {
                                throw new Error('BUSY');
                              }
                              try {
                                await workspace.renameChat(
                                  activeItem.metadata.id,
                                  activeItem.metadata.revision,
                                  title,
                                );
                                await refresh();
                                setStatus('Chat title saved locally.');
                              } catch {
                                setStatus('Unable to rename chat.');
                                throw new Error('RENAME_FAILED');
                              }
                            }
                          : undefined
                      }
                      onDeleteChat={
                        activeItem
                          ? async () => {
                              if (moveLease.current || !workspace.chatAIIdle) {
                                throw new Error('BUSY');
                              }
                              setArtifactTarget(null);
                              setFollowUpContext(null);
                              artifactTriggerRef.current = null;
                              try {
                                const result = await workspace.delete(
                                  activeItem.metadata.id,
                                  activeItem.metadata.revision,
                                );
                                setRecords(old =>
                                  old.filter(row => row.metadata.id !== activeItem.metadata.id),
                                );
                                setContextIds(old =>
                                  old.filter(id => id !== activeItem.metadata.id),
                                );
                                updateRecordDraft(activeItem.metadata.id, null);
                                if (selectedRef.current === activeItem.metadata.id) {
                                  applySelection(null);
                                }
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
                            }
                          : undefined
                      }
                      canMoveToVault={Boolean(
                        activeItem &&
                          workspace.vaultMovesEnabled &&
                          selectedPrivacy &&
                          !selectedPrivacy.locked &&
                          !selectedPrivacy.pending &&
                          !moving,
                      )}
                      movingToVault={moving}
                      onMoveToVault={
                        activeItem && workspace.vaultMovesEnabled
                          ? async () => {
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
                                  activeItem.metadata.id,
                                  activeItem.metadata.revision,
                                  true,
                                );
                                setRecords(old =>
                                  old.filter(row => row.metadata.id !== activeItem.metadata.id),
                                );
                                setContextIds(old =>
                                  old.filter(id => id !== activeItem.metadata.id),
                                );
                                updateRecordDraft(activeItem.metadata.id, null);
                                if (selectedRef.current === activeItem.metadata.id) {
                                  applySelection(null);
                                }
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
                            }
                          : undefined
                      }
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
                    workspace={workspace}
                    defaultKind={captureDefaultKind}
                    lockEpoch={vaultLockEpoch}
                    onCapture={async input => {
                      await handleKnowledgeCapture(input);
                    }}
                    onCaptureWithPolicy={handleKnowledgeCapture}
                  />
                  <KnowledgeBrowser
                    query={query}
                    filters={filters}
                    availableTags={availableTags}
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
                    onSearch={() => void search(query, filters)}
                    onReset={() => {
                      searchGeneration.current++;
                      setSearchView(null);
                      setQuery('');
                      setFilters(defaultBrowserFilters);
                      applySelection(null);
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
                  {selectedContextRecords.length > 0 ? (
                    <section
                      aria-label="Selected chat context"
                      className="vl-card vl-knowledge-context-bar"
                    >
                      <div className="vl-knowledge-context-bar__meta">
                        <UiStatusPill
                          tone="privacy"
                          icon="chat"
                          label={`${selectedContextRecords.length} selected for chat context`}
                        />
                        <div className="vl-knowledge-context-bar__chips">
                          {selectedContextRecords.map(rec => (
                            <UiChip
                              key={rec.metadata.id}
                              label={rec.payload.title || `Untitled ${rec.metadata.kind}`}
                              selected
                              removeLabel={`Remove ${rec.payload.title || 'record'} from chat context`}
                              onRemove={() => toggleContextRecord(rec.metadata.id)}
                            />
                          ))}
                        </div>
                      </div>
                      <div className="vl-knowledge-context-bar__actions">
                        <UiButton
                          variant="primary"
                          icon="chat"
                          disabled={moving}
                          onClick={() => requestChatWithContext(selectedContextRecords)}
                        >
                          Start chat with selected
                        </UiButton>
                        <UiButton
                          variant="ghost"
                          onClick={() => setContextIds([])}
                        >
                          Clear selection
                        </UiButton>
                      </div>
                    </section>
                  ) : null}
                  {searchView ? (
                    <LocalSearchResults
                      view={searchView}
                      selectedId={selected}
                      records={records}
                      selectedContextIds={selectedContextSet}
                      onToggleContext={toggleContextRecord}
                      unsavedIds={unsavedIds}
                      onOpen={hit => void openSearchHit(hit)}
                    />
                  ) : filteredKnowledgeRecords.length === 0 ? (
                    hasLiveQueryOrFilters && knowledgeRecords.length > 0 ? (
                      <UiEmptyState
                        icon="search"
                        title="No matching records"
                        description="Try adjusting your search query or clearing active kind, tag, date, or policy filters."
                        primaryAction={
                          <UiButton
                            variant="outline"
                            onClick={() => {
                              searchGeneration.current++;
                              setSearchView(null);
                              setQuery('');
                              setFilters(defaultBrowserFilters);
                            }}
                          >
                            Reset filters
                          </UiButton>
                        }
                      />
                    ) : (
                      <UiEmptyState
                        icon="document"
                        title="No saved knowledge yet"
                        description="Capture a note, fact, receipt, event, or document locally on this device."
                      />
                    )
                  ) : (
                    renderRecordList(
                      filteredKnowledgeRecords,
                      'Knowledge records',
                      'Untitled',
                      true,
                    )
                  )}
                  {activeItem && renderSelectedDetails(activeItem)}
                </section>
              )}

              {section === 'vault' && (
                <section id="workspace-vault" aria-label="Vault workspace" className="vl-section">
                  <VaultPanel
                    workspace={workspace}
                    onChanged={refresh}
                    onAskLocalAI={handleAskVaultLocalAI}
                    onAskCloudAI={handleAskVaultCloudAI}
                    onLock={() => {
                      const snap = vault?.snapshot();
                      if (snap && !snap.unlocked && lastVaultUnlockedRef.current === true) {
                        lastVaultUnlockedRef.current = false;
                        onVaultLock();
                      }
                    }}
                  />
                </section>
              )}

              {section === 'notes' && (
                <section id="workspace-notes" aria-label="Notes workspace" className="vl-section">
                  <div className="vl-knowledge-section-header">
                    <h2>Notes</h2>
                    {noteRecords.length > 0 ? (
                      <UiButton
                        variant="primary"
                        icon="plus"
                        busy={creatingNote}
                        disabled={creatingNote || moving}
                        onClick={requestNewNote}
                      >
                        New note
                      </UiButton>
                    ) : null}
                  </div>
                  {listPartial ? (
                    <UiBanner
                      tone="info"
                      message="Showing a bounded subset of saved records on this device."
                    />
                  ) : null}
                  {noteRecords.length === 0 && !newNoteDraftOpen ? (
                    <UiEmptyState
                      icon="note"
                      title="No saved notes."
                      description="Create a Markdown note locally or save an assistant response as a note."
                      primaryAction={
                        <UiButton
                          variant="primary"
                          icon="plus"
                          busy={creatingNote}
                          disabled={creatingNote || moving}
                          onClick={requestNewNote}
                        >
                          New note
                        </UiButton>
                      }
                    />
                  ) : noteRecords.length > 0 ? (
                    renderRecordList(noteRecords, 'Saved notes', 'Untitled note')
                  ) : null}
                  {newNoteDraftOpen && !activeItem ? (
                    <LocalRecordEditor
                      key={`new-note-draft-${vaultLockEpoch}`}
                      workspace={workspace}
                      record={ephemeralNoteRecord}
                      onChanged={refresh}
                      lockEpoch={vaultLockEpoch}
                      draftMode
                      onSaveNew={saveNewNoteDraft}
                      onCancelNew={() => setNewNoteDraftOpen(false)}
                    />
                  ) : null}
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
                          onClick={() => {
                            setCaptureDefaultKind('document');
                            switchSection('knowledge');
                          }}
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
                <section
                  id="workspace-settings"
                  aria-label="Settings workspace"
                  className="vl-section"
                >
                  <Settings
                    workspace={workspace}
                    selected={item ?? null}
                    lockEpoch={vaultLockEpoch}
                    onChanged={refresh}
                    theme={theme}
                    onThemeChange={setTheme}
                    initialSection={settingsInitialSection}
                    onOpenVault={() => switchSection('vault')}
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

          {workspace ? (
            <FirstTimeSetupModal
              open={
                !setupSuppressedForSession &&
                !setupPrefs.completed &&
                !setupPrefs.dismissed &&
                !isSetupSuppressedInRawStorage() &&
                records.length === 0 &&
                selected === null &&
                pendingCreatedChatIdRef.current === null &&
                workspace.chatAIIdle !== false &&
                section !== 'settings'
              }
              workspace={workspace}
              theme={theme}
              onThemeChange={setTheme}
              onClose={() => setSetupSuppressedForSession(true)}
              onDismiss={() => setSetupSuppressedForSession(true)}
              onOpenVault={() => {
                setSetupSuppressedForSession(true);
                writeSetupPreferences({ dismissed: true });
                switchSection('vault');
              }}
              onPrepareModel={
                typeof workspace.prepareAI === 'function'
                  ? () => {
                      void workspace
                        .prepareAI(AbortSignal.timeout(120000), pct => {
                          setStatus(`Preparing on-device model: ${Math.round(pct * 100)}%`);
                        })
                        .then(() => setStatus('On-device model ready.'))
                        .catch(() => setStatus('On-device model preparation unavailable.'));
                    }
                  : undefined
              }
              onComplete={() => {
                setSetupSuppressedForSession(true);
                setStatus('Workspace setup complete.');
              }}
            />
          ) : null}
        </section>
      </WorkspaceFrame>
    </SourceNavigationContext.Provider>
  );
}
