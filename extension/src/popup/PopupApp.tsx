import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { UiIcon } from '@web/components/UiButton';
import {
  MAX_CLIP_SOURCE_TITLE_CHARS,
  MAX_TEXT_CLIP_UTF8_BYTES,
  measureUtf8Bytes,
  sanitizeClipSourceUrl,
} from '../contracts/clip-payload';
import {
  EXTENSION_BUS_CHANNEL_NAME,
  EXTENSION_MESSAGE_SCHEMA_VERSION,
  type ExtensionBusEvent,
  type ExtensionMessage,
} from '../contracts/messages';
import { enqueueClip, type ClipSessionStorageArea } from '../host/clip-queue';
import {
  type ChromeRuntimeMessagingLike,
  type ChromeStorageAreaLike,
  type CrossViewCoordinator,
  type CrossViewSnapshot,
} from '../host/cross-view-sync';
import { ExtensionSurfaceBar, type ExtensionStatusTone } from '../ui/ExtensionSurfaceBar';
import { useCrossViewCoordinator } from '../ui/useCrossViewCoordinator';
import { useExtensionThemeSync } from '../ui/useExtensionThemeSync';
import './popup.css';

const RESTRICTED_TAB_HINT = 'Open an http(s) webpage to clip content';
const FALLBACK_QUICK_ASK_URL = 'https://localhost/quick-ask';

export interface PopupChromeTab {
  readonly id?: number | undefined;
  readonly windowId?: number | undefined;
  readonly url?: string | undefined;
  readonly title?: string | undefined;
  readonly lastAccessed?: number | undefined;
}

export interface PopupChromeApi {
  readonly runtime?: (ChromeRuntimeMessagingLike & {
    readonly getURL?: ((path: string) => string) | undefined;
    readonly openOptionsPage?: (() => Promise<void> | void) | undefined;
  }) | undefined;
  readonly tabs?: {
    readonly query?: ((
      queryInfo: { readonly active?: true; readonly currentWindow: true },
      callback?: (tabs: PopupChromeTab[]) => void,
    ) => Promise<PopupChromeTab[]> | void) | undefined;
    readonly create?: ((
      createProperties: { readonly url: string },
    ) => Promise<unknown> | void) | undefined;
  } | undefined;
  readonly sidePanel?: {
    readonly open?: ((options: {
      readonly windowId?: number | undefined;
      readonly tabId?: number | undefined;
    }) => Promise<void> | void) | undefined;
  } | undefined;
  readonly windows?: {
    readonly getCurrent?: (() => Promise<{ readonly id?: number | undefined }>) | undefined;
  } | undefined;
  readonly storage?: {
    readonly local?: ChromeStorageAreaLike | undefined;
    readonly session?: ClipSessionStorageArea | undefined;
  } | undefined;
}

export interface PopupAppProps {
  readonly chromeApi?: PopupChromeApi | undefined;
  readonly coordinator?: CrossViewCoordinator | undefined;
  readonly clipStorage?: ClipSessionStorageArea | undefined;
}

interface ActiveTabState {
  readonly status: 'loading' | 'clippable' | 'restricted' | 'unknown';
  readonly tabId?: number | undefined;
  readonly windowId?: number | undefined;
  readonly sanitizedUrl: string | null;
  readonly title: string;
}

interface RuntimeActionResult {
  readonly ok: boolean;
  readonly errorCode?: string | undefined;
  readonly message?: string | undefined;
}

const INITIAL_TAB_STATE: ActiveTabState = {
  status: 'loading',
  sanitizedUrl: null,
  title: '',
};

function resolveChromeApi(explicit?: PopupChromeApi): PopupChromeApi | undefined {
  if (explicit !== undefined) {
    return explicit;
  }
  return (globalThis as { chrome?: PopupChromeApi }).chrome;
}

function clampSourceTitle(rawTitle: string | undefined, fallback: string): string {
  const trimmed = typeof rawTitle === 'string' ? rawTitle.trim() : '';
  if (trimmed.length === 0) {
    return fallback;
  }
  return trimmed.slice(0, MAX_CLIP_SOURCE_TITLE_CHARS);
}

function clampUtf8Text(text: string, maxBytes: number): string {
  if (measureUtf8Bytes(text) <= maxBytes) {
    return text;
  }
  let end = text.length;
  while (end > 0 && measureUtf8Bytes(text.slice(0, end)) > maxBytes) {
    end = Math.max(0, end - 256);
    if (
      end > 0 &&
      text.charCodeAt(end - 1) >= 0xd800 &&
      text.charCodeAt(end - 1) <= 0xdbff
    ) {
      end -= 1;
    }
  }
  return text.slice(0, end);
}

async function runTabsQuery(
  queryFn: NonNullable<NonNullable<PopupChromeApi['tabs']>['query']>,
  queryInfo: { readonly active?: true; readonly currentWindow: true },
): Promise<PopupChromeTab[]> {
  return new Promise<PopupChromeTab[]>((resolve, reject) => {
    let settled = false;
    const done = (items: PopupChromeTab[]) => {
      if (!settled) {
        settled = true;
        resolve(items);
      }
    };
    try {
      const maybePromise = queryFn(queryInfo, result => {
        done(Array.isArray(result) ? result : []);
      });
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        Promise.resolve(maybePromise).then(
          result => done(Array.isArray(result) ? result : []),
          err => {
            if (!settled) {
              settled = true;
              reject(err);
            }
          },
        );
      }
    } catch (err) {
      if (!settled) {
        settled = true;
        reject(err);
      }
    }
  });
}

async function queryActiveTab(chromeApi?: PopupChromeApi): Promise<PopupChromeTab | null> {
  const queryFn = chromeApi?.tabs?.query;
  if (typeof queryFn !== 'function') {
    return null;
  }
  try {
    const tabs = await runTabsQuery(queryFn, { active: true, currentWindow: true });
    const primary = tabs[0] ?? null;
    const ownPrefix =
      typeof chromeApi?.runtime?.getURL === 'function' ? chromeApi.runtime.getURL('') : '';
    if (
      primary &&
      (primary.url === undefined ||
        (ownPrefix.startsWith('chrome-extension://') && primary.url.startsWith(ownPrefix)))
    ) {
      const windowTabs = await runTabsQuery(queryFn, { currentWindow: true });
      const peerTabs = windowTabs
        .filter(
          t =>
            t.id !== primary.id &&
            typeof t.url === 'string' &&
            t.url.length > 0 &&
            (!ownPrefix.startsWith('chrome-extension://') || !t.url.startsWith(ownPrefix)) &&
            t.url !== 'about:blank',
        )
        .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
      if (peerTabs[0]) {
        return peerTabs[0];
      }
    }
    return primary;
  } catch {
    return null;
  }
}

function deriveActiveTabState(tab: PopupChromeTab | null, hasTabsQuery: boolean): ActiveTabState {
  if (!hasTabsQuery || tab === null) {
    return {
      status: 'unknown',
      sanitizedUrl: null,
      title: '',
    };
  }

  if (typeof tab.url === 'string') {
    const sanitized = sanitizeClipSourceUrl(tab.url);
    if (sanitized === null) {
      return {
        status: 'restricted',
        tabId: tab.id,
        windowId: tab.windowId,
        sanitizedUrl: null,
        title: clampSourceTitle(tab.title, 'Restricted page'),
      };
    }
    return {
      status: 'clippable',
      tabId: tab.id,
      windowId: tab.windowId,
      sanitizedUrl: sanitized,
      title: clampSourceTitle(tab.title, 'Active webpage'),
    };
  }

  return {
    status: 'unknown',
    tabId: tab.id,
    windowId: tab.windowId,
    sanitizedUrl: null,
    title: clampSourceTitle(tab.title, 'Active webpage'),
  };
}

function parseRuntimeActionResponse(raw: unknown): RuntimeActionResult {
  if (raw && typeof raw === 'object' && 'ok' in raw) {
    const record = raw as { ok?: unknown; errorCode?: unknown; message?: unknown };
    if (record.ok === false) {
      return {
        ok: false,
        errorCode: typeof record.errorCode === 'string' ? record.errorCode : 'ACTION_FAILED',
        message: typeof record.message === 'string' ? record.message : undefined,
      };
    }
  }
  return { ok: true };
}

async function sendRuntimeMessage(
  chromeApi: PopupChromeApi | undefined,
  message: ExtensionMessage,
): Promise<RuntimeActionResult> {
  const send = chromeApi?.runtime?.sendMessage;
  if (typeof send !== 'function') {
    return { ok: false, errorCode: 'RUNTIME_UNAVAILABLE' };
  }
  try {
    const raw = await Promise.resolve(send(message));
    return parseRuntimeActionResponse(raw);
  } catch {
    return { ok: false, errorCode: 'RECEIVING_END_UNAVAILABLE' };
  }
}

function broadcastBusEvent(
  chromeApi: PopupChromeApi | undefined,
  event: ExtensionBusEvent,
): void {
  if (typeof BroadcastChannel === 'function') {
    try {
      const channel = new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME);
      channel.postMessage(event);
      channel.close();
    } catch {
      // Ignore closed/unsupported BroadcastChannel environments.
    }
  }

  const send = chromeApi?.runtime?.sendMessage;
  if (typeof send === 'function') {
    try {
      const maybePromise = send(event);
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(maybePromise).catch(() => {});
      }
    } catch {
      // Absorb missing background receiver errors cleanly.
    }
  }
}

function openSidePanelFromGesture(
  chromeApi: PopupChromeApi | undefined,
  activeTab: ActiveTabState,
): Promise<boolean> {
  const sidePanelOpen = chromeApi?.sidePanel?.open;
  if (typeof sidePanelOpen === 'function') {
    if (activeTab.windowId !== undefined) {
      try {
        return Promise.resolve(sidePanelOpen({ windowId: activeTab.windowId })).then(
          () => true,
          () => false,
        );
      } catch {
        return Promise.resolve(false);
      }
    }
    if (activeTab.tabId !== undefined) {
      try {
        return Promise.resolve(sidePanelOpen({ tabId: activeTab.tabId })).then(
          () => true,
          () => false,
        );
      } catch {
        return Promise.resolve(false);
      }
    }
    const getCurrentWindow = chromeApi?.windows?.getCurrent;
    if (typeof getCurrentWindow === 'function') {
      return Promise.resolve(getCurrentWindow())
        .then(win => {
          if (typeof win?.id === 'number') {
            return Promise.resolve(sidePanelOpen({ windowId: win.id })).then(
              () => true,
              () => false,
            );
          }
          return false;
        })
        .catch(() => false);
    }
  }

  return sendRuntimeMessage(chromeApi, {
    schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
    type: 'OPEN_SIDE_PANEL',
    ...(activeTab.tabId !== undefined ? { tabId: activeTab.tabId } : {}),
    ...(activeTab.windowId !== undefined ? { windowId: activeTab.windowId } : {}),
  }).then(result => result.ok);
}

async function openStudioTab(chromeApi: PopupChromeApi | undefined): Promise<boolean> {
  const tabsCreate = chromeApi?.tabs?.create;
  const getURL = chromeApi?.runtime?.getURL;
  if (typeof tabsCreate === 'function' && typeof getURL === 'function') {
    try {
      await Promise.resolve(tabsCreate({ url: getURL('workspace.html') }));
      return true;
    } catch {
      return false;
    }
  }

  const openOptionsPage = chromeApi?.runtime?.openOptionsPage;
  if (typeof openOptionsPage === 'function') {
    try {
      await Promise.resolve(openOptionsPage());
      return true;
    } catch {
      return false;
    }
  }

  const runtimeResult = await sendRuntimeMessage(chromeApi, {
    schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
    type: 'OPEN_STUDIO_TAB',
  });
  return runtimeResult.ok;
}

function formatPopupClipError(errorCode: string | undefined, fallback?: string): string {
  switch (errorCode) {
    case 'RESTRICTED_ORIGIN':
    case 'SCRIPT_INJECTION_FAILED':
      return RESTRICTED_TAB_HINT;
    case 'EMPTY_SELECTION':
      return 'Highlight text on the page first, then clip selection.';
    case 'NO_TABLES_FOUND':
      return 'No data tables were found on the active page.';
    case 'CSV_TOO_LARGE':
      return 'Table exceeds the 2 MB CSV clip limit.';
    case 'EMPTY_CONTENT':
      return 'No readable article content was found on this page.';
    case 'NO_ACTIVE_TAB':
      return 'No active webpage tab found. Focus a webpage and try again.';
    default:
      return fallback ?? 'Unable to clip active tab right now';
  }
}

export function PopupApp({
  chromeApi,
  coordinator: externalCoordinator,
  clipStorage,
}: PopupAppProps = {}) {
  const resolvedChromeApi = useMemo(() => resolveChromeApi(chromeApi), [chromeApi]);

  const coordinator = useCrossViewCoordinator(externalCoordinator, {
    surface: 'popup',
    runtime: resolvedChromeApi?.runtime ?? null,
    storageArea: resolvedChromeApi?.storage?.local ?? null,
  });

  const [snapshot, setSnapshot] = useState<CrossViewSnapshot>(() => coordinator.getSnapshot());
  const [activeTab, setActiveTab] = useState<ActiveTabState>(INITIAL_TAB_STATE);
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState('');
  const [includePageExcerpt, setIncludePageExcerpt] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<ExtensionStatusTone>('neutral');
  const prevVaultLockedRef = useRef<boolean>(snapshot.vaultLocked);

  useEffect(() => {
    setSnapshot(coordinator.getSnapshot());
    return coordinator.subscribe(next => {
      setSnapshot(next);
    });
  }, [coordinator]);

  useEffect(() => {
    if (!prevVaultLockedRef.current && snapshot.vaultLocked) {
      setQuestion('');
      setIncludePageExcerpt(false);
    }
    prevVaultLockedRef.current = snapshot.vaultLocked;
  }, [snapshot.vaultLocked]);

  const { themePreference, resolvedTheme } = useExtensionThemeSync({
    coordinator,
    surface: 'popup',
  });

  useEffect(() => {
    let active = true;
    const hasTabsQuery = typeof resolvedChromeApi?.tabs?.query === 'function';
    if (!hasTabsQuery) {
      setActiveTab({
        status: 'unknown',
        sanitizedUrl: null,
        title: '',
      });
      return;
    }
    void queryActiveTab(resolvedChromeApi).then(tab => {
      if (!active) {
        return;
      }
      const next = deriveActiveTabState(tab, true);
      setActiveTab(next);
      if (next.status === 'restricted') {
        setIncludePageExcerpt(false);
      }
    });
    return () => {
      active = false;
    };
  }, [resolvedChromeApi]);

  const isRestrictedTab = activeTab.status === 'restricted';
  const canClipActiveTab = !isRestrictedTab;

  const setStatus = (message: string, tone: ExtensionStatusTone) => {
    setStatusMessage(message);
    setStatusTone(tone);
  };

  const handleToggleDeviceOnly = (nextDeviceOnly: boolean) => {
    coordinator.broadcastDeviceOnly(nextDeviceOnly);
    setStatus(
      nextDeviceOnly
        ? 'Device Only active (zero network egress)'
        : 'Hybrid Ready enabled (online opt-in unlocked)',
      nextDeviceOnly ? 'privacy' : 'neutral',
    );
  };

  const handleLockVault = () => {
    coordinator.broadcastVaultLock();
    setStatus('Vault locked across all extension views', 'privacy');
  };

  const handleClipAction = async (
    kind: 'selection' | 'page' | 'table',
  ): Promise<void> => {
    if (isRestrictedTab) {
      setStatus(RESTRICTED_TAB_HINT, 'warning');
      return;
    }
    if (kind !== 'table') {
      // Preserve Chrome transient user gesture for sidePanel.open before async runtime awaits.
      void openSidePanelFromGesture(resolvedChromeApi, activeTab);
    }
    setBusy(true);
    try {
      const tabField = activeTab.tabId !== undefined ? { tabId: activeTab.tabId } : {};
      const message: ExtensionMessage =
        kind === 'selection'
          ? {
              schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
              type: 'CLIP_ACTIVE_SELECTION',
              intent: 'save-note',
              ...tabField,
            }
          : kind === 'page'
            ? {
                schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
                type: 'CLIP_ACTIVE_PAGE',
                intent: 'save-note',
                ...tabField,
              }
            : {
                schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
                type: 'CLIP_ACTIVE_TABLES',
                intent: 'analyze-csv',
                ...tabField,
              };

      const result = await sendRuntimeMessage(resolvedChromeApi, message);
      if (!result.ok) {
        setStatus(formatPopupClipError(result.errorCode, result.message), 'warning');
        return;
      }

      if (kind === 'selection') {
        setStatus('Selection clipped to VaultLens note', 'privacy');
      } else if (kind === 'page') {
        setStatus('Page clipped as Markdown', 'privacy');
      } else {
        setStatus('Table extracted for CSV analytics', 'privacy');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleOpenSidePanel = () => {
    const openedPromise = openSidePanelFromGesture(resolvedChromeApi, activeTab);
    void openedPromise.then(opened => {
      if (!opened) {
        setStatus('Open Side Panel via toolbar or Alt+Shift+V', 'warning');
      }
    });
  };

  const handleOpenStudio = () => {
    void openStudioTab(resolvedChromeApi).then(opened => {
      if (!opened) {
        setStatus('Unable to open Full Studio Tab', 'warning');
      }
    });
  };

  const handleQuickAskSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = question.trim();
    if (trimmed.length === 0) {
      setStatus('Enter a question to ask VaultLens', 'warning');
      return;
    }

    // Preserve Chrome transient user gesture for sidePanel.open before async storage awaits.
    const sidePanelPromise = openSidePanelFromGesture(resolvedChromeApi, activeTab);

    setBusy(true);
    const clipId = crypto.randomUUID();
    const sourceUrl = activeTab.sanitizedUrl ?? FALLBACK_QUICK_ASK_URL;
    const sourceTitle = activeTab.sanitizedUrl
      ? clampSourceTitle(activeTab.title, 'Active webpage')
      : 'Popup Quick Ask';
    const boundedContent = clampUtf8Text(trimmed, MAX_TEXT_CLIP_UTF8_BYTES);
    const storageTarget = clipStorage ?? resolvedChromeApi?.storage?.session;

    const stagePromise = enqueueClip(
      {
        id: clipId,
        kind: 'selection',
        intent: 'ask-chat',
        sourceTitle,
        sourceUrl,
        capturedAtMs: Date.now(),
        content: boundedContent,
      },
      storageTarget ? { storage: storageTarget } : undefined,
    );

    void (async () => {
      try {
        const [staged, opened] = await Promise.all([stagePromise, sidePanelPromise]);
        if (includePageExcerpt && canClipActiveTab) {
          await sendRuntimeMessage(resolvedChromeApi, {
            schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
            type: 'CLIP_ACTIVE_PAGE',
            intent: 'ask-chat',
            ...(activeTab.tabId !== undefined ? { tabId: activeTab.tabId } : {}),
          });
        }
        broadcastBusEvent(resolvedChromeApi, {
          schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
          type: 'CLIP_STAGED',
          clipId: staged.id,
          kind: staged.kind,
          intent: staged.intent,
          sourceSurface: 'popup',
          emittedAtMs: Date.now(),
        });
        setQuestion('');
        setStatus(
          opened
            ? 'Question staged for Side Panel chat'
            : 'Question staged; press Alt+Shift+V for Side Panel',
          'privacy',
        );
      } catch {
        setStatus('Unable to stage question for Side Panel chat', 'danger');
      } finally {
        setBusy(false);
      }
    })();
  };

  return (
    <div
      className="vl-ext-popup-shell"
      data-ext-surface="popup"
      data-theme={resolvedTheme}
      data-theme-preference={themePreference}
      data-device-only={snapshot.deviceOnly ? 'true' : 'false'}
      data-vault-locked={snapshot.vaultLocked ? 'true' : 'false'}
      data-testid="popup-app-shell"
    >
      <ExtensionSurfaceBar
        surface="popup"
        deviceOnly={snapshot.deviceOnly}
        vaultLocked={snapshot.vaultLocked}
        statusMessage={statusMessage}
        statusTone={statusTone}
        busy={busy}
        clipDisabled={!canClipActiveTab}
        onToggleDeviceOnly={handleToggleDeviceOnly}
        onClipPage={() => {
          void handleClipAction('page');
        }}
        onClipTable={() => {
          void handleClipAction('table');
        }}
        onLockVault={handleLockVault}
        onOpenStudio={handleOpenStudio}
      />

      <main className="vl-ext-popup-main">
        <h1 className="vl-ext-sr-only">VaultLens Quick Actions</h1>
        {isRestrictedTab ? (
          <div
            role="note"
            data-testid="popup-restricted-notice"
            className="vl-ext-popup-context vl-ext-popup-context--restricted"
          >
            <UiIcon name="warning" size={16} />
            <span className="vl-ext-popup-context-text">{RESTRICTED_TAB_HINT}</span>
          </div>
        ) : activeTab.sanitizedUrl ? (
          <div className="vl-ext-popup-context" data-testid="popup-active-tab-context">
            <UiIcon name="info" size={14} />
            <span className="vl-ext-popup-context-text" title={activeTab.sanitizedUrl}>
              {activeTab.title}
            </span>
          </div>
        ) : null}

        <section className="vl-ext-popup-section" aria-label="1-Click Active-Tab Capture">
          <h2 className="vl-ext-popup-section-title">Active-Tab Capture</h2>
          <div className="vl-ext-popup-capture-grid">
            <button
              type="button"
              data-testid="popup-clip-selection-btn"
              className="vl-ext-popup-card-btn"
              disabled={busy || !canClipActiveTab}
              onClick={() => {
                void handleClipAction('selection');
              }}
            >
              <span className="vl-ext-popup-card-icon" aria-hidden="true">
                <UiIcon name="note" size={18} />
              </span>
              <span className="vl-ext-popup-card-body">
                <span className="vl-ext-popup-card-title">Clip Selection to Note</span>
                <span className="vl-ext-popup-card-desc">
                  Save highlighted text locally as a Markdown note
                </span>
              </span>
            </button>

            <button
              type="button"
              data-testid="popup-clip-page-btn"
              className="vl-ext-popup-card-btn"
              disabled={busy || !canClipActiveTab}
              onClick={() => {
                void handleClipAction('page');
              }}
            >
              <span className="vl-ext-popup-card-icon" aria-hidden="true">
                <UiIcon name="document" size={18} />
              </span>
              <span className="vl-ext-popup-card-body">
                <span className="vl-ext-popup-card-title">Clip Full Page as Markdown</span>
                <span className="vl-ext-popup-card-desc">
                  Extract clean article text without scripts or passwords
                </span>
              </span>
            </button>

            <button
              type="button"
              data-testid="popup-clip-table-btn"
              className="vl-ext-popup-card-btn"
              disabled={busy || !canClipActiveTab}
              onClick={() => {
                void handleClipAction('table');
              }}
            >
              <span className="vl-ext-popup-card-icon" aria-hidden="true">
                <UiIcon name="table" size={18} />
              </span>
              <span className="vl-ext-popup-card-body">
                <span className="vl-ext-popup-card-title">
                  Extract Page Table &rarr; CSV Analytics
                </span>
                <span className="vl-ext-popup-card-desc">
                  Convert HTML table to formula-safe CSV for local analytics
                </span>
              </span>
            </button>
          </div>
        </section>

        <section className="vl-ext-popup-section" aria-label="Quick Ask VaultLens">
          <form className="vl-ext-popup-ask-form" onSubmit={handleQuickAskSubmit}>
            <label htmlFor="popup-quick-ask-input" className="vl-ext-popup-ask-label">
              Quick Ask VaultLens
            </label>
            <textarea
              id="popup-quick-ask-input"
              data-testid="popup-quick-ask-input"
              className="vl-ext-popup-ask-input"
              placeholder="Ask a question or summarize this page..."
              value={question}
              disabled={busy}
              onChange={e => setQuestion(e.target.value)}
            />
            <div className="vl-ext-popup-ask-footer">
              <label className="vl-ext-popup-checkbox-label">
                <input
                  type="checkbox"
                  data-testid="popup-quick-ask-include-page"
                  checked={includePageExcerpt && canClipActiveTab}
                  disabled={busy || !canClipActiveTab}
                  onChange={e => setIncludePageExcerpt(e.target.checked)}
                />
                <span>Include active page excerpt</span>
              </label>

              <button
                type="submit"
                data-testid="popup-quick-ask-submit"
                className="vl-ext-popup-submit-btn vl-ext-popup-submit-btn--primary"
                disabled={busy}
              >
                <UiIcon name="chat" size={14} />
                <span>Ask in Side Panel</span>
              </button>
            </div>
          </form>
        </section>

        <nav className="vl-ext-popup-launchers" aria-label="Workspace Launchers">
          <button
            type="button"
            data-testid="popup-open-sidepanel-btn"
            className="vl-ext-popup-launcher-btn vl-ext-popup-launcher-btn--primary"
            onClick={handleOpenSidePanel}
          >
            <UiIcon name="chat" size={16} />
            <span>Open Side Panel</span>
          </button>

          <button
            type="button"
            data-testid="popup-open-studio-btn"
            className="vl-ext-popup-launcher-btn"
            onClick={handleOpenStudio}
          >
            <UiIcon name="expand" size={16} />
            <span>Open Full Studio Tab</span>
          </button>
        </nav>
      </main>
    </div>
  );
}
