import { useCallback, useEffect, useRef, useState } from 'react';
import type { NormalRecord } from '../core/storage/schema';
import type { WorkspaceRelease } from '../core/knowledge/local-workspace';
import { LocalWorkspace } from '../core/knowledge/local-workspace';
import { ChatPrivacyAction } from './ChatPrivacyAction';
import { WorkspaceSync } from './WorkspaceSync';
import { WorkspaceStorage } from './WorkspaceStorage';
import { VaultPanel } from './VaultPanel';
import { Settings } from './Settings';
import { PrivacyActivity } from './PrivacyActivity';
import { KnowledgeBrowser, browserQuery, defaultBrowserFilters } from './KnowledgeBrowser';
import type { BrowserFilters } from './KnowledgeBrowser';
import { ChatSidebar } from './ChatSidebar';
import { OfflineSetup } from './OfflineSetup';
import { KnowledgeCapture } from './KnowledgeCapture';
import { LocalRecordEditor } from './LocalRecordEditor';
import { AttachmentPanel } from './AttachmentPanel';
import { LocalChat } from './LocalChat';
import { LocalRecordPolicy } from './LocalRecordPolicy';
import { LocalSearchResults, matchesSearchRevision } from './LocalSearchResults';
import type { LocalSearchView, LocalSearchHit } from './LocalSearchResults';
import { WorkspaceFrame, type WorkspaceSection } from './WorkspaceFrame';

function isSpreadsheetMime(mime: string | null): boolean {
  return mime === 'text/csv' || (mime?.endsWith('spreadsheetml.sheet') ?? false);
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
  const [records, setRecords] = useState<NormalRecord[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [status, setStatus] = useState('Opening local storage…');
  const [section, setSection] = useState<WorkspaceSection>('chats');
  const [filters, setFilters] = useState<BrowserFilters>(defaultBrowserFilters);
  const [query, setQuery] = useState('');
  const [searchView, setSearchView] = useState<LocalSearchView | null>(null);
  const [vaultLockEpoch, setVaultLockEpoch] = useState(0);
  const onVaultLock = useCallback(() => setVaultLockEpoch(n => n + 1), []);
  const current = useRef<LocalWorkspace | null>(null);
  const generation = useRef(0);
  const searchGeneration = useRef(0);
  const selectedRef = useRef<string | null>(null);
  const recordsRef = useRef<NormalRecord[]>([]);
  recordsRef.current = records;
  const sectionRef = useRef<WorkspaceSection>(section);
  sectionRef.current = section;

  const selectRecord = useCallback((id: string | null, explicitRecord?: NormalRecord) => {
    selectedRef.current = id;
    setSelected(id);
    if (!id) return;
    const target = explicitRecord ?? recordsRef.current.find(r => r.metadata.id === id);
    if (target) {
      const targetSection = sectionForRecord(target, sectionRef.current);
      sectionRef.current = targetSection;
      setSection(targetSection);
    }
  }, []);

  const switchSection = useCallback(
    (nextSection: WorkspaceSection) => {
      searchGeneration.current++;
      setSearchView(null);
      selectRecord(null);
      sectionRef.current = nextSection;
      setSection(nextSection);
    },
    [selectRecord],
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
      if (selectedRef.current && !next.some(row => row.metadata.id === selectedRef.current)) {
        selectRecord(null);
      }
      setStatus(
        result.partial ? 'Showing a bounded subset of saved records.' : 'Local storage ready.',
      );
    } catch {
      if (ticket === generation.current && current.current === w) {
        recordsRef.current = [];
        setRecords([]);
        selectRecord(null);
        setStatus('Storage unavailable or changed. Reload to retry.');
      }
    }
  }, [selectRecord]);

  useEffect(() => {
    let disposed = false;
    let opened: LocalWorkspace | null = null;
    setWorkspace(null);
    recordsRef.current = [];
    setRecords([]);
    selectRecord(null);
    setSearchView(null);
    void LocalWorkspace.open(
      () => {
        if (!disposed) {
          searchGeneration.current++;
          setSearchView(null);
          recordsRef.current = [];
          setRecords([]);
          selectRecord(null);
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
        void w
          .recoverStartup()
          .then(async result => {
            if (!disposed) {
              await refresh();
              if (!disposed && (result.cleanupPending || result.blobPending || result.indexPartial)) {
                setStatus('Local recovery has pending work.');
              }
            }
          })
          .catch(() => {
            if (!disposed) setStatus('Some local recovery work is pending.');
          });
      })
      .catch(() => {
        if (!disposed) setStatus('Local storage unavailable. No records were changed.');
      });
    return () => {
      disposed = true;
      generation.current++;
      searchGeneration.current++;
      opened?.close();
      if (current.current === opened) current.current = null;
    };
  }, [refresh, release, transitionVerified, recoveryVerified, selectRecord]);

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
  const [moving, setMoving] = useState(false);
  const moveLease = useRef(false);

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
    selectRecord(null);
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
    selectRecord(null);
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
      selectRecord(hit.id, record);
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
      <div key={activeRecord.metadata.id + ':' + activeRecord.metadata.revision}>
        <p>
          Revision {activeRecord.metadata.revision} · {activeRecord.metadata.policy.egress} ·{' '}
          {activeRecord.metadata.origin}
        </p>
        {activeRecord.metadata.kind === 'chat' ? (
          <LocalChat
            workspace={workspace}
            record={activeRecord}
            onChanged={refresh}
            lockEpoch={vaultLockEpoch}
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
        {activeRecord.metadata.kind === 'chat' && (
          <button
            type="button"
            disabled={moving}
            onClick={() => {
              const title = window.prompt('Rename chat', activeRecord.payload.title);
              if (title?.trim()) {
                void workspace
                  .renameChat(activeRecord.metadata.id, activeRecord.metadata.revision, title)
                  .then(() => refresh())
                  .catch(() => setStatus('Unable to rename chat.'));
              }
            }}
          >
            Rename chat
          </button>
        )}
        <LocalRecordPolicy workspace={workspace} record={activeRecord} onChanged={refresh} />
        <ChatPrivacyAction
          locked={selectedPrivacy?.locked ?? true}
          enabled={workspace.vaultMovesEnabled && !!selectedPrivacy}
          pending={moving || selectedPrivacy?.pending === true}
          remoteCleanupPending={selectedPrivacy?.remoteCleanupPending === true}
          onMove={async () => {
            if (moveLease.current || !selectedPrivacy || selectedPrivacy.locked || selectedPrivacy.pending) {
              return;
            }
            moveLease.current = true;
            setMoving(true);
            try {
              const result = await workspace.moveToVault(
                activeRecord.metadata.id,
                activeRecord.metadata.revision,
                true,
              );
              setRecords(old => old.filter(row => row.metadata.id !== activeRecord.metadata.id));
              if (selectedRef.current === activeRecord.metadata.id) selectRecord(null);
              await refresh();
              setStatus(
                'Revision ' +
                  result.revision +
                  ' fenced locally. Encrypted move and cleanup are pending; unlock Vault to resume.',
              );
            } catch {
              setStatus('Move unavailable or Vault locked.');
            } finally {
              moveLease.current = false;
              setMoving(false);
            }
          }}
        />
        {!selectedPrivacy && (
          <p role="status">Privacy state unavailable or refreshing; move disabled.</p>
        )}
        <button
          type="button"
          disabled={moving}
          onClick={() => {
            if (moveLease.current || !window.confirm('Delete this revision? Cleanup may remain pending.')) {
              return;
            }
            void workspace
              .delete(activeRecord.metadata.id, activeRecord.metadata.revision)
              .then(async result => {
                setRecords(old => old.filter(row => row.metadata.id !== activeRecord.metadata.id));
                if (selectedRef.current === activeRecord.metadata.id) selectRecord(null);
                await refresh();
                setStatus(
                  result.cleanup === 'cleaned'
                    ? 'Deleted locally.'
                    : 'Record inaccessible. Cleanup pending.',
                );
              })
              .catch(() => setStatus('Delete failed or record changed.'));
          }}
        >
          Delete selected record
        </button>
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

  return (
    <WorkspaceFrame
      activeSection={section}
      onSelectSection={switchSection}
    >
      <section aria-label="Local knowledge" className="vl-section">
        <p role="status">{status}</p>
        {workspace && (
          <>
            {section === 'chats' && (
              <section id="workspace-chats" aria-label="Chats workspace" className="vl-section">
                <h2>Ask anything</h2>
                <button
                  type="button"
                  onClick={() =>
                    void workspace
                      .newChat('New chat')
                      .then(async r => {
                        await refresh();
                        if (current.current === workspace) {
                          selectRecord(r.id);
                        }
                      })
                      .catch(() => setStatus('Unable to create chat.'))
                  }
                >
                  Start a chat
                </button>
                <ChatSidebar
                  records={records}
                  selected={selected}
                  onSelect={id => selectRecord(id)}
                />
                {activeItem && renderSelectedDetails(activeItem)}
              </section>
            )}

            {section === 'knowledge' && (
              <section id="workspace-knowledge" aria-label="Knowledge workspace" className="vl-section">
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
                    selectRecord(null);
                    setFilters(value);
                  }}
                  onSearch={() => void search()}
                  onReset={() => {
                    setQuery('');
                    setFilters(defaultBrowserFilters);
                    void refresh();
                  }}
                />
                <button
                  type="button"
                  onClick={() =>
                    void workspace
                      .recoverCleanup()
                      .then(async result => {
                        await refresh();
                        setStatus(
                          result.pending
                            ? 'Local cleanup still pending (' + result.pending + ').'
                            : 'Local cleanup recovered.',
                        );
                      })
                      .catch(() => setStatus('Cleanup unavailable.'))
                  }
                >
                  Resume local cleanup
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void workspace
                      .repairIndex()
                      .then(result =>
                        setStatus(
                          result.partial
                            ? 'Index recovery incomplete; some results may be missing.'
                            : 'Local index recovery completed.',
                        ),
                      )
                      .catch(() => setStatus('Index recovery unavailable.'))
                  }
                >
                  Repair local index
                </button>
                {searchView ? (
                  <LocalSearchResults view={searchView} onOpen={hit => void openSearchHit(hit)} />
                ) : (
                  <ul>
                    {knowledgeRecords.map(r => (
                      <li key={r.metadata.id}>
                        <button type="button" onClick={() => selectRecord(r.metadata.id)}>
                          {r.payload.title || 'Untitled'} ({r.metadata.kind})
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {activeItem && renderSelectedDetails(activeItem)}
              </section>
            )}

            {section === 'vault' && (
              <section id="workspace-vault" aria-label="Vault workspace" className="vl-section">
                <VaultPanel workspace={workspace} onChanged={refresh} onLock={onVaultLock} />
              </section>
            )}

            {section === 'notes' && (
              <section id="workspace-notes" aria-label="Notes workspace" className="vl-section">
                <h2>Notes</h2>
                {noteRecords.length === 0 ? (
                  <p>No saved notes.</p>
                ) : (
                  <ul>
                    {noteRecords.map(r => (
                      <li key={r.metadata.id}>
                        <button type="button" onClick={() => selectRecord(r.metadata.id)}>
                          {r.payload.title || 'Untitled note'}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {activeItem && renderSelectedDetails(activeItem)}
              </section>
            )}

            {section === 'analytics' && (
              <section id="workspace-analytics" aria-label="Analytics workspace" className="vl-section">
                <h2>Analytics</h2>
                {analyticsRecords.length === 0 ? (
                  <p>No spreadsheets or datasets available yet.</p>
                ) : (
                  <ul>
                    {analyticsRecords.map(r => (
                      <li key={r.metadata.id}>
                        <button type="button" onClick={() => selectRecord(r.metadata.id)}>
                          {r.payload.title || 'Untitled dataset'} ({r.metadata.kind})
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {activeItem && renderSelectedDetails(activeItem)}
              </section>
            )}

            {section === 'settings' && (
              <section id="workspace-settings" aria-label="Settings workspace" className="vl-section">
                <Settings workspace={workspace} />
                <OfflineSetup workspace={workspace} />
                <WorkspaceStorage workspace={workspace} onChanged={refresh} />
                <WorkspaceSync workspace={workspace} selected={item ?? null} onChanged={refresh} />
                <PrivacyActivity workspace={workspace} />
              </section>
            )}
          </>
        )}
      </section>
    </WorkspaceFrame>
  );
}
