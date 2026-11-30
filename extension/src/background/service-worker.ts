import {
  parseClipPayload,
  sanitizeClipSourceUrl,
  type ClipIntent,
  type ClipPayload,
} from '../contracts/clip-payload';
import {
  EXTENSION_BUS_CHANNEL_NAME,
  EXTENSION_MESSAGE_SCHEMA_VERSION,
  parseExtensionMessage,
  type ExtensionBusEvent,
} from '../contracts/messages';
import {
  consumeAllClips,
  consumeClip,
  enqueueClip,
  type ClipSessionStorageArea,
} from '../host/clip-queue';
import {
  createCrossViewCoordinator,
  type BroadcastChannelLike,
  type ChromeRuntimeMessagingLike,
  type ChromeStorageAreaLike,
  type CrossViewCoordinator,
  type CrossViewSnapshot,
} from '../host/cross-view-sync';
import {
  registerExtensionContextMenus,
  resolveContextMenuClipAction,
  type ChromeContextMenusLike,
} from './context-menus';

export const AUTO_LOCK_ALARM_NAME = 'vaultlens-auto-lock' as const;
export const AUTO_LOCK_LEASE_MINUTES = 15 as const;
export const IDLE_DETECTION_INTERVAL_SECONDS = 300 as const;
export const CONTENT_CLIPPER_SCRIPT_FILE = 'content-clipper.js' as const;
const SESSION_BOOTED_KEY = 'vaultlens:ext:session-booted' as const;
const POLICY_INVALIDATED_CHANNEL_NAME = 'vaultlens:policy-invalidated' as const;

export interface BackgroundTabInfo {
  readonly id?: number | undefined;
  readonly windowId?: number | undefined;
  readonly url?: string | undefined;
  readonly pendingUrl?: string | undefined;
  readonly lastAccessed?: number | undefined;
}

export interface BackgroundEventSource<TArgs extends readonly unknown[]> {
  addListener(callback: (...args: TArgs) => void): void;
  removeListener?(callback: (...args: TArgs) => void): void;
}

export interface BackgroundRuntimeMessageEventSource {
  addListener(
    callback: (
      message: unknown,
      sender: unknown,
      sendResponse: (response: unknown) => void,
    ) => boolean | void,
  ): void;
  removeListener?(
    callback: (
      message: unknown,
      sender: unknown,
      sendResponse: (response: unknown) => void,
    ) => boolean | void,
  ): void;
}

export interface BackgroundChromeApi {
  readonly runtime: ChromeRuntimeMessagingLike & {
    readonly getURL?: ((path: string) => string) | undefined;
    readonly onInstalled: BackgroundEventSource<[details: { reason: string }]>;
    readonly onStartup?: BackgroundEventSource<[]> | undefined;
    readonly onMessage: BackgroundRuntimeMessageEventSource;
  };
  readonly contextMenus: ChromeContextMenusLike & {
    readonly onClicked: BackgroundEventSource<
      [info: { menuItemId: string | number }, tab?: BackgroundTabInfo]
    >;
  };
  readonly commands: {
    readonly onCommand: BackgroundEventSource<[command: string, tab?: BackgroundTabInfo]>;
  };
  readonly sidePanel?:
    | {
        readonly setPanelBehavior?:
          | ((options: { openPanelOnActionClick: boolean }) => Promise<void> | void)
          | undefined;
        readonly open?:
          | ((options: { tabId?: number; windowId?: number }) => Promise<void> | void)
          | undefined;
      }
    | undefined;
  readonly scripting?:
    | {
        readonly executeScript?:
          | ((injection: {
              target: { tabId: number };
              files: string[];
            }) => Promise<unknown>)
          | undefined;
      }
    | undefined;
  readonly tabs?:
    | {
        readonly query?:
          | ((queryInfo: {
              active?: boolean;
              lastFocusedWindow?: boolean;
              currentWindow?: boolean;
            }) => Promise<BackgroundTabInfo[]>)
          | undefined;
        readonly get?: ((tabId: number) => Promise<BackgroundTabInfo>) | undefined;
        readonly sendMessage?:
          | ((tabId: number, message: unknown) => Promise<unknown>)
          | undefined;
        readonly create?:
          | ((createProperties: { url: string }) => Promise<BackgroundTabInfo | undefined>)
          | undefined;
      }
    | undefined;
  readonly idle: {
    readonly setDetectionInterval?: ((intervalInSeconds: number) => void) | undefined;
    readonly onStateChanged: BackgroundEventSource<[newState: 'active' | 'idle' | 'locked']>;
  };
  readonly alarms: {
    readonly create?:
      | ((name: string, alarmInfo: { delayInMinutes: number }) => Promise<void> | void)
      | undefined;
    readonly clear?: ((name: string) => Promise<boolean> | void) | undefined;
    readonly onAlarm: BackgroundEventSource<[alarm: { name: string }]>;
  };
  readonly storage?:
    | {
        readonly session?: ClipSessionStorageArea | undefined;
        readonly local?: ChromeStorageAreaLike | undefined;
      }
    | undefined;
}

export interface BackgroundServiceWorkerOptions {
  readonly createBroadcastChannel?: ((name: string) => BroadcastChannelLike | null) | undefined;
  readonly webStorage?: Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
}

export interface BackgroundActionResult {
  readonly ok: boolean;
  readonly errorCode?: string | undefined;
  readonly clip?: ClipPayload | undefined;
  readonly clips?: readonly ClipPayload[] | undefined;
  readonly snapshot?: CrossViewSnapshot | undefined;
}

export interface BackgroundServiceWorkerController {
  getSnapshot(): CrossViewSnapshot;
  getCoordinator(): CrossViewCoordinator;
  lockVaultNow(): CrossViewSnapshot;
  dispose(): void;
}

function resolveDefaultChromeApi(): BackgroundChromeApi | undefined {
  const chromeGlobal = (globalThis as { chrome?: BackgroundChromeApi }).chrome;
  if (!chromeGlobal?.runtime || !chromeGlobal.idle || !chromeGlobal.alarms) {
    return undefined;
  }
  return chromeGlobal;
}

function isBusEventType(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) {
    return false;
  }
  const type = (raw as { type?: unknown }).type;
  return (
    type === 'VAULT_STATE_CHANGED' ||
    type === 'DEVICE_ONLY_CHANGED' ||
    type === 'THEME_PREFERENCE_CHANGED' ||
    type === 'CLIP_STAGED'
  );
}

function resolveExtensionPageUrl(chromeApi: BackgroundChromeApi, path: string): string {
  const normalized = path.replace(/^\/+/, '');
  if (typeof chromeApi.runtime.getURL === 'function') {
    return chromeApi.runtime.getURL(normalized);
  }
  return normalized;
}

export function initBackgroundServiceWorker(
  explicitChromeApi?: BackgroundChromeApi,
  options?: BackgroundServiceWorkerOptions,
): BackgroundServiceWorkerController {
  const chromeApi = explicitChromeApi ?? resolveDefaultChromeApi();
  if (!chromeApi) {
    throw new Error('CHROME_BACKGROUND_API_UNAVAILABLE');
  }

  let disposed = false;

  const coordinator = createCrossViewCoordinator({
    surface: 'background',
    runtime: chromeApi.runtime,
    storageArea: chromeApi.storage?.local ?? null,
    webStorage: 'webStorage' in (options ?? {}) ? options?.webStorage : undefined,
    createBroadcastChannel: options?.createBroadcastChannel,
  });

  let busChannel: BroadcastChannelLike | null = null;
  if (options?.createBroadcastChannel) {
    busChannel = options.createBroadcastChannel(EXTENSION_BUS_CHANNEL_NAME);
  } else if (typeof BroadcastChannel === 'function') {
    busChannel = new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME);
  }

  const scheduleAutoLockAlarm = (): void => {
    try {
      const maybePromise = chromeApi.alarms.create?.(AUTO_LOCK_ALARM_NAME, {
        delayInMinutes: AUTO_LOCK_LEASE_MINUTES,
      });
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(maybePromise).catch(() => {});
      }
    } catch {
      // Ignore alarm registration failures in restricted environments.
    }
  };

  const clearAutoLockAlarm = (): void => {
    try {
      const maybePromise = chromeApi.alarms.clear?.(AUTO_LOCK_ALARM_NAME);
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(maybePromise).catch(() => {});
      }
    } catch {
      // Ignore alarm teardown failures.
    }
  };

  const broadcastBusEvent = (event: ExtensionBusEvent): void => {
    if (disposed) return;
    if (busChannel) {
      try {
        busChannel.postMessage(event);
      } catch {
        // Ignore closed BroadcastChannel errors.
      }
    }
    if (typeof chromeApi.runtime.sendMessage === 'function') {
      try {
        const maybePromise = chromeApi.runtime.sendMessage(event);
        if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(maybePromise).catch(() => {
            // Absorb "Receiving end does not exist" when no extension view is open.
          });
        }
      } catch {
        // Ignore runtime send failures when no receiver is connected.
      }
    }
  };

  const lockVaultNow = (): CrossViewSnapshot => {
    clearAutoLockAlarm();
    const policyChannel = options?.createBroadcastChannel
      ? options.createBroadcastChannel(POLICY_INVALIDATED_CHANNEL_NAME)
      : typeof BroadcastChannel === 'function'
        ? new BroadcastChannel(POLICY_INVALIDATED_CHANNEL_NAME)
        : null;
    if (policyChannel) {
      try {
        policyChannel.postMessage({ type: 'invalidate', senderId: 'ext-service-worker' });
      } catch {
        // Ignore closed BroadcastChannel errors.
      } finally {
        try {
          policyChannel.close();
        } catch {
          // Ignore close errors.
        }
      }
    }
    return coordinator.broadcastVaultLock();
  };

  const ownExtensionPrefix = resolveExtensionPageUrl(chromeApi, '');
  const isOwnExtensionPageUrl = (candidateUrl: unknown): boolean =>
    typeof candidateUrl === 'string' &&
    ownExtensionPrefix.startsWith('chrome-extension://') &&
    candidateUrl.startsWith(ownExtensionPrefix);

  const resolveActiveTab = async (
    explicitTab?: BackgroundTabInfo,
    explicitTabId?: number,
  ): Promise<BackgroundTabInfo | null> => {
    if (explicitTab?.id !== undefined) {
      return explicitTab;
    }
    if (explicitTabId !== undefined) {
      if (typeof chromeApi.tabs?.get === 'function') {
        try {
          return await chromeApi.tabs.get(explicitTabId);
        } catch {
          return { id: explicitTabId };
        }
      }
      return { id: explicitTabId };
    }
    if (typeof chromeApi.tabs?.query === 'function') {
      try {
        const activeTabs = await chromeApi.tabs.query({
          active: true,
          lastFocusedWindow: true,
        });
        let candidate: BackgroundTabInfo | null = activeTabs[0] ?? null;
        if (!candidate) {
          const currentWindowTabs = await chromeApi.tabs.query({
            active: true,
            currentWindow: true,
          });
          candidate = currentWindowTabs[0] ?? null;
        }
        const candidateUrl = candidate ? (candidate.url ?? candidate.pendingUrl) : undefined;
        if (
          candidate &&
          (candidateUrl === undefined || isOwnExtensionPageUrl(candidateUrl))
        ) {
          const windowTabs = await chromeApi.tabs.query({ lastFocusedWindow: true });
          const peerTabs = windowTabs
            .filter(t => {
              const u = t.url ?? t.pendingUrl;
              return (
                t.id !== undefined &&
                t.id !== candidate.id &&
                typeof u === 'string' &&
                u.length > 0 &&
                !isOwnExtensionPageUrl(u) &&
                u !== 'about:blank'
              );
            })
            .sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0));
          if (peerTabs[0]) {
            return peerTabs[0];
          }
        }
        return candidate;
      } catch {
        return null;
      }
    }
    return null;
  };

  const openSidePanelSurface = async (
    windowId?: number,
    tabId?: number,
  ): Promise<BackgroundActionResult> => {
    if (typeof chromeApi.sidePanel?.open !== 'function') {
      return { ok: false, errorCode: 'SIDE_PANEL_UNAVAILABLE' };
    }
    try {
      let targetWindowId = windowId;
      let targetTabId = tabId;
      if (targetWindowId === undefined && targetTabId === undefined) {
        const activeTab = await resolveActiveTab();
        targetWindowId = activeTab?.windowId;
        targetTabId = activeTab?.id;
      }
      if (targetWindowId !== undefined) {
        await chromeApi.sidePanel.open({ windowId: targetWindowId });
        return { ok: true };
      }
      if (targetTabId !== undefined) {
        await chromeApi.sidePanel.open({ tabId: targetTabId });
        return { ok: true };
      }
      return { ok: false, errorCode: 'NO_ACTIVE_WINDOW' };
    } catch {
      return { ok: false, errorCode: 'SIDE_PANEL_OPEN_FAILED' };
    }
  };

  const openStudioTab = async (
    route?: string,
    clipId?: string,
  ): Promise<BackgroundActionResult> => {
    if (typeof chromeApi.tabs?.create !== 'function') {
      return { ok: false, errorCode: 'TABS_API_UNAVAILABLE' };
    }
    try {
      const params = new URLSearchParams();
      if (route) {
        const normalizedSection = route
          .replace(/^workspace\.html#?/i, '')
          .replace(/^#/, '')
          .trim();
        if (normalizedSection.length > 0) {
          params.set('section', normalizedSection);
        }
      }
      if (clipId) {
        params.set('clipId', clipId);
      }
      const query = params.toString();
      const targetPath = query.length > 0 ? `workspace.html?${query}` : 'workspace.html';
      await chromeApi.tabs.create({
        url: resolveExtensionPageUrl(chromeApi, targetPath),
      });
      return { ok: true };
    } catch {
      return { ok: false, errorCode: 'OPEN_STUDIO_FAILED' };
    }
  };

  const stageAndBroadcastClip = async (
    payload: ClipPayload,
    targetSurface?: 'sidepanel' | 'workspace',
  ): Promise<ClipPayload> => {
    const staged = await enqueueClip(payload, {
      storage: chromeApi.storage?.session,
    });
    broadcastBusEvent({
      schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
      type: 'CLIP_STAGED',
      clipId: staged.id,
      kind: staged.kind,
      intent: staged.intent,
      ...(targetSurface ? { targetSurface } : {}),
      emittedAtMs: Date.now(),
      sourceSurface: 'background',
    });
    return staged;
  };

  const runActiveTabClip = async (params: {
    extractionType: 'EXTRACT_ACTIVE_SELECTION' | 'EXTRACT_ACTIVE_PAGE' | 'EXTRACT_ACTIVE_TABLES';
    intent: ClipIntent;
    openSurface: 'sidepanel' | 'workspace' | 'none';
    tab?: BackgroundTabInfo | undefined;
    tabId?: number | undefined;
    tableIndex?: number | undefined;
  }): Promise<BackgroundActionResult> => {
    const targetTab = await resolveActiveTab(params.tab, params.tabId);
    if (!targetTab || targetTab.id === undefined) {
      return { ok: false, errorCode: 'NO_ACTIVE_TAB' };
    }

    const tabUrl = targetTab.url ?? targetTab.pendingUrl;
    if (tabUrl !== undefined && sanitizeClipSourceUrl(tabUrl) === null) {
      return { ok: false, errorCode: 'RESTRICTED_ORIGIN' };
    }

    if (typeof chromeApi.scripting?.executeScript !== 'function') {
      return { ok: false, errorCode: 'SCRIPTING_UNAVAILABLE' };
    }

    try {
      await chromeApi.scripting.executeScript({
        target: { tabId: targetTab.id },
        files: [CONTENT_CLIPPER_SCRIPT_FILE],
      });
    } catch {
      return { ok: false, errorCode: 'SCRIPT_INJECTION_FAILED' };
    }

    if (typeof chromeApi.tabs?.sendMessage !== 'function') {
      return { ok: false, errorCode: 'TABS_MESSAGING_UNAVAILABLE' };
    }

    const request =
      params.extractionType === 'EXTRACT_ACTIVE_TABLES'
        ? {
            schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
            type: 'EXTRACT_ACTIVE_TABLES' as const,
            intent: params.intent,
            ...(params.tableIndex !== undefined ? { tableIndex: params.tableIndex } : {}),
          }
        : {
            schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
            type: params.extractionType,
            intent: params.intent,
          };

    let extractionResponse: unknown;
    try {
      extractionResponse = await chromeApi.tabs.sendMessage(targetTab.id, request);
    } catch {
      return { ok: false, errorCode: 'CLIPPER_COMMUNICATION_FAILED' };
    }

    if (
      typeof extractionResponse !== 'object' ||
      extractionResponse === null ||
      (extractionResponse as { ok?: unknown }).ok !== true
    ) {
      const errCode =
        typeof (extractionResponse as { errorCode?: unknown } | null)?.errorCode === 'string'
          ? (extractionResponse as { errorCode: string }).errorCode
          : 'EXTRACTION_FAILED';
      return { ok: false, errorCode: errCode };
    }

    const parsedPayload = parseClipPayload((extractionResponse as { payload?: unknown }).payload);
    if (!parsedPayload.ok) {
      return { ok: false, errorCode: parsedPayload.errorCode };
    }

    const targetSurface =
      params.openSurface === 'workspace' || params.openSurface === 'sidepanel'
        ? params.openSurface
        : undefined;
    const staged = await stageAndBroadcastClip(parsedPayload.payload, targetSurface);

    if (params.openSurface === 'workspace') {
      const studioResult = await openStudioTab('analytics', staged.id);
      if (!studioResult.ok) {
        return { ok: false, errorCode: studioResult.errorCode, clip: staged };
      }
    } else if (params.openSurface === 'sidepanel') {
      // Best-effort Side Panel open: after async extraction/storage awaits, Chrome may decline
      // sidePanel.open without a synchronous user gesture even though the clip is already staged.
      await openSidePanelSurface(targetTab.windowId, targetTab.id);
    }

    return { ok: true, clip: staged };
  };

  const enforceColdBootPosture = async (forceReset: boolean): Promise<void> => {
    if (disposed) return;
    const sessionStorage = chromeApi.storage?.session;
    if (!sessionStorage) {
      return;
    }

    try {
      if (!forceReset) {
        const existing = await sessionStorage.get(SESSION_BOOTED_KEY);
        if (existing[SESSION_BOOTED_KEY] === true) {
          return;
        }
      }
      await sessionStorage.set({ [SESSION_BOOTED_KEY]: true });
      if (disposed) return;

      const storedLocal = await chromeApi.storage?.local?.get('vaultlens:ext:cross-view-state');
      if (disposed) return;

      const persistedRaw = storedLocal?.['vaultlens:ext:cross-view-state'] as
        | { deviceOnly?: unknown; vaultLocked?: unknown }
        | undefined;
      const snap = coordinator.getSnapshot();
      if (!snap.deviceOnly || persistedRaw?.deviceOnly === false) {
        coordinator.broadcastDeviceOnly(true);
      }
      if (!snap.vaultLocked || persistedRaw?.vaultLocked === false) {
        lockVaultNow();
      }
    } catch {
      // Ignore session storage unavailability in restricted test harnesses.
    }
  };

  const onStartupListener = (): void => {
    void enforceColdBootPosture(true);
  };

  const onInstalledListener = (): void => {
    void registerExtensionContextMenus(chromeApi.contextMenus);
    try {
      const maybePromise = chromeApi.sidePanel?.setPanelBehavior?.({
        openPanelOnActionClick: false,
      });
      if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
        void Promise.resolve(maybePromise).catch(() => {});
      }
    } catch {
      // Ignore unsupported sidePanel behavior errors.
    }
    try {
      chromeApi.idle.setDetectionInterval?.(IDLE_DETECTION_INTERVAL_SECONDS);
    } catch {
      // Ignore idle interval errors.
    }
  };

  const onContextMenuClickedListener = (
    info: { menuItemId: string | number },
    tab?: BackgroundTabInfo,
  ): void => {
    const action = resolveContextMenuClipAction(info.menuItemId);
    if (!action) {
      return;
    }
    void runActiveTabClip({
      extractionType: action.extractionType,
      intent: action.intent,
      openSurface: action.openSurface,
      tab,
    });
  };

  const onCommandListener = (command: string, tab?: BackgroundTabInfo): void => {
    if (command === 'lock-vault-now') {
      lockVaultNow();
      return;
    }
    if (command === 'open-side-panel') {
      void openSidePanelSurface(tab?.windowId, tab?.id);
      return;
    }
    if (command === 'quick-clip-selection') {
      void runActiveTabClip({
        extractionType: 'EXTRACT_ACTIVE_SELECTION',
        intent: 'save-note',
        openSurface: 'sidepanel',
        tab,
      });
    }
  };

  const onIdleStateChangedListener = (newState: 'active' | 'idle' | 'locked'): void => {
    if (newState === 'idle' || newState === 'locked') {
      lockVaultNow();
    }
  };

  const onAlarmListener = (alarm: { name: string }): void => {
    if (alarm.name === AUTO_LOCK_ALARM_NAME) {
      lockVaultNow();
    }
  };

  const onRuntimeMessageListener = (
    rawMessage: unknown,
    sender: unknown,
    sendResponse: (response: unknown) => void,
  ): boolean | void => {
    const senderRecord =
      typeof sender === 'object' && sender !== null
        ? (sender as { tab?: unknown; url?: unknown })
        : undefined;
    if (senderRecord?.tab !== undefined && !isOwnExtensionPageUrl(senderRecord.url)) {
      sendResponse({ ok: false, errorCode: 'UNAUTHORIZED_SENDER' });
      return false;
    }

    if (isBusEventType(rawMessage)) {
      const parsedBus = parseExtensionMessage(rawMessage);
      if (parsedBus.ok && parsedBus.message.type === 'VAULT_STATE_CHANGED') {
        if (parsedBus.message.locked) {
          clearAutoLockAlarm();
        } else {
          scheduleAutoLockAlarm();
        }
      }
      return false;
    }

    const parsed = parseExtensionMessage(rawMessage);
    if (!parsed.ok) {
      sendResponse({ ok: false, errorCode: parsed.errorCode });
      return false;
    }

    const msg = parsed.message;

    if (msg.type === 'PING_BACKGROUND') {
      sendResponse({ ok: true, snapshot: coordinator.getSnapshot() });
      return false;
    }

    if (msg.type === 'VAULT_LOCK_NOW') {
      const snapshot = lockVaultNow();
      sendResponse({ ok: true, snapshot });
      return false;
    }

    if (msg.type === 'STAGE_CLIP_PAYLOAD') {
      void stageAndBroadcastClip(msg.payload)
        .then(clip => sendResponse({ ok: true, clip }))
        .catch(() => sendResponse({ ok: false, errorCode: 'STAGE_CLIP_FAILED' }));
      return true;
    }

    if (msg.type === 'CONSUME_STAGED_CLIPS') {
      const op = msg.clipId
        ? consumeClip(msg.clipId, { storage: chromeApi.storage?.session }).then(clip =>
            clip ? [clip] : [],
          )
        : consumeAllClips({ storage: chromeApi.storage?.session });
      void op
        .then(clips => sendResponse({ ok: true, clips }))
        .catch(() => sendResponse({ ok: false, errorCode: 'CONSUME_CLIPS_FAILED' }));
      return true;
    }

    if (msg.type === 'OPEN_SIDE_PANEL') {
      void openSidePanelSurface(msg.windowId, msg.tabId)
        .then(result => sendResponse(result))
        .catch(() => sendResponse({ ok: false, errorCode: 'SIDE_PANEL_OPEN_FAILED' }));
      return true;
    }

    if (msg.type === 'OPEN_STUDIO_TAB') {
      void openStudioTab(msg.route, msg.clipId)
        .then(result => sendResponse(result))
        .catch(() => sendResponse({ ok: false, errorCode: 'OPEN_STUDIO_FAILED' }));
      return true;
    }

    if (msg.type === 'CLIP_ACTIVE_TAB') {
      const extractionType =
        msg.kind === 'selection'
          ? 'EXTRACT_ACTIVE_SELECTION'
          : msg.kind === 'table-csv'
            ? 'EXTRACT_ACTIVE_TABLES'
            : 'EXTRACT_ACTIVE_PAGE';
      const defaultIntent: ClipIntent = msg.kind === 'table-csv' ? 'analyze-csv' : 'save-note';
      const defaultSurface = msg.kind === 'table-csv' ? 'workspace' : 'sidepanel';
      void runActiveTabClip({
        extractionType,
        intent: msg.intent ?? defaultIntent,
        openSurface: msg.openSurface ?? defaultSurface,
        tabId: msg.tabId,
        tableIndex: msg.tableIndex,
      })
        .then(result => sendResponse(result))
        .catch(() => sendResponse({ ok: false, errorCode: 'CLIP_FAILED' }));
      return true;
    }

    if (msg.type === 'CLIP_ACTIVE_SELECTION') {
      void runActiveTabClip({
        extractionType: 'EXTRACT_ACTIVE_SELECTION',
        intent: msg.intent ?? 'save-note',
        openSurface: 'sidepanel',
        tabId: msg.tabId,
      })
        .then(result => sendResponse(result))
        .catch(() => sendResponse({ ok: false, errorCode: 'CLIP_FAILED' }));
      return true;
    }

    if (msg.type === 'CLIP_ACTIVE_PAGE') {
      void runActiveTabClip({
        extractionType: 'EXTRACT_ACTIVE_PAGE',
        intent: msg.intent ?? 'save-note',
        openSurface: 'sidepanel',
        tabId: msg.tabId,
      })
        .then(result => sendResponse(result))
        .catch(() => sendResponse({ ok: false, errorCode: 'CLIP_FAILED' }));
      return true;
    }

    if (msg.type === 'CLIP_ACTIVE_TABLES') {
      void runActiveTabClip({
        extractionType: 'EXTRACT_ACTIVE_TABLES',
        intent: msg.intent ?? 'analyze-csv',
        openSurface: 'workspace',
        tabId: msg.tabId,
        tableIndex: msg.tableIndex,
      })
        .then(result => sendResponse(result))
        .catch(() => sendResponse({ ok: false, errorCode: 'CLIP_FAILED' }));
      return true;
    }

    sendResponse({ ok: false, errorCode: 'INVALID_MESSAGE' });
    return false;
  };

  // Synchronously register all MV3 top-level listeners and behavior before returning.
  chromeApi.runtime.onInstalled.addListener(onInstalledListener);
  chromeApi.runtime.onStartup?.addListener(onStartupListener);
  chromeApi.contextMenus.onClicked.addListener(onContextMenuClickedListener);
  chromeApi.commands.onCommand.addListener(onCommandListener);
  chromeApi.runtime.onMessage.addListener(onRuntimeMessageListener);
  chromeApi.idle.onStateChanged.addListener(onIdleStateChangedListener);
  chromeApi.alarms.onAlarm.addListener(onAlarmListener);
  void enforceColdBootPosture(false);

  try {
    const maybePromise = chromeApi.sidePanel?.setPanelBehavior?.({
      openPanelOnActionClick: false,
    });
    if (maybePromise && typeof (maybePromise as PromiseLike<unknown>).then === 'function') {
      void Promise.resolve(maybePromise).catch(() => {});
    }
  } catch {
    // Ignore unsupported sidePanel behavior errors.
  }

  try {
    chromeApi.idle.setDetectionInterval?.(IDLE_DETECTION_INTERVAL_SECONDS);
  } catch {
    // Ignore idle detection setup errors.
  }

  return {
    getSnapshot: () => coordinator.getSnapshot(),
    getCoordinator: () => coordinator,
    lockVaultNow,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      coordinator.dispose();
      if (busChannel) {
        try {
          busChannel.close();
        } catch {
          // Ignore close errors.
        }
        busChannel = null;
      }
      chromeApi.runtime.onInstalled.removeListener?.(onInstalledListener);
      chromeApi.runtime.onStartup?.removeListener?.(onStartupListener);
      chromeApi.contextMenus.onClicked.removeListener?.(onContextMenuClickedListener);
      chromeApi.commands.onCommand.removeListener?.(onCommandListener);
      chromeApi.runtime.onMessage.removeListener?.(onRuntimeMessageListener);
      chromeApi.idle.onStateChanged.removeListener?.(onIdleStateChangedListener);
      chromeApi.alarms.onAlarm.removeListener?.(onAlarmListener);
    },
  };
}

const isServiceWorkerRuntime =
  typeof document === 'undefined' &&
  typeof (globalThis as { chrome?: { runtime?: { onInstalled?: unknown } } }).chrome?.runtime
    ?.onInstalled === 'object';

if (isServiceWorkerRuntime) {
  initBackgroundServiceWorker();
}
