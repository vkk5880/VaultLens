// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXTENSION_MESSAGE_SCHEMA_VERSION } from '../../src/contracts/messages';
import { createCrossViewCoordinator } from '../../src/host/cross-view-sync';
import {
  clearAllStagedClips,
  peekPendingClips,
  type ClipSessionStorageArea,
} from '../../src/host/clip-queue';
import {
  CONTEXT_MENU_IDS,
  registerExtensionContextMenus,
} from '../../src/background/context-menus';
import {
  AUTO_LOCK_ALARM_NAME,
  IDLE_DETECTION_INTERVAL_SECONDS,
  initBackgroundServiceWorker,
  type BackgroundChromeApi,
} from '../../src/background/service-worker';

function createMockSessionStorage(): ClipSessionStorageArea {
  const store = new Map<string, unknown>();
  return {
    async get(keys) {
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
      }
      return Object.fromEntries(store.entries());
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        store.delete(k);
      }
    },
  };
}

function createMockChromeHarness() {
  const installedListeners: Array<(details: { reason: string }) => void> = [];
  const menuClickedListeners: Array<(info: { menuItemId: string | number }, tab?: { id?: number; windowId?: number; url?: string }) => void> = [];
  const commandListeners: Array<(command: string, tab?: { id?: number; windowId?: number; url?: string }) => void> = [];
  const runtimeMessageListeners: Array<
    (message: unknown, sender: unknown, sendResponse: (res: unknown) => void) => boolean | void
  > = [];
  const idleStateListeners: Array<(state: 'active' | 'idle' | 'locked') => void> = [];
  const alarmListeners: Array<(alarm: { name: string }) => void> = [];

  const createdMenus: Array<{ id: string; title: string; contexts: string[] }> = [];
  const runtimeBroadcasts: unknown[] = [];
  const localStore = new Map<string, unknown>();
  const sessionStorage = createMockSessionStorage();

  const chromeApi: BackgroundChromeApi = {
    runtime: {
      getURL: vi.fn((path: string) => `chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/${path.replace(/^\/+/, '')}`),
      sendMessage: vi.fn(async (message: unknown) => {
        runtimeBroadcasts.push(message);
      }),
      onInstalled: {
        addListener: vi.fn(cb => {
          installedListeners.push(cb);
        }),
      },
      onMessage: {
        addListener: vi.fn(cb => {
          runtimeMessageListeners.push(cb);
        }),
        removeListener: vi.fn(cb => {
          const idx = runtimeMessageListeners.indexOf(cb);
          if (idx >= 0) runtimeMessageListeners.splice(idx, 1);
        }),
      },
    },
    contextMenus: {
      removeAll: vi.fn(async () => {
        createdMenus.length = 0;
      }),
      create: vi.fn(props => {
        createdMenus.push({
          id: props.id,
          title: props.title,
          contexts: [...props.contexts],
        });
      }),
      onClicked: {
        addListener: vi.fn(cb => {
          menuClickedListeners.push(cb);
        }),
      },
    },
    commands: {
      onCommand: {
        addListener: vi.fn(cb => {
          commandListeners.push(cb);
        }),
      },
    },
    sidePanel: {
      setPanelBehavior: vi.fn(async () => undefined),
      open: vi.fn(async () => undefined),
    },
    scripting: {
      executeScript: vi.fn(async () => [{ result: undefined }]),
    },
    tabs: {
      query: vi.fn(async () => [{ id: 42, windowId: 7, url: 'https://docs.example.com/guide' }]),
      sendMessage: vi.fn(async (_tabId: number, rawMessage: unknown) => {
        const msg = rawMessage as { type: string; intent?: string };
        if (msg.type === 'EXTRACT_ACTIVE_TABLES') {
          return {
            ok: true,
            payload: {
              id: 'clip-table-1',
              kind: 'table-csv',
              intent: msg.intent ?? 'analyze-csv',
              sourceTitle: 'Revenue Table',
              sourceUrl: 'https://docs.example.com/guide',
              capturedAtMs: 1_700_000_000_000,
              content: 'region,revenue\nNA,100\nEU,200',
              rowCount: 2,
              columnCount: 2,
            },
          };
        }
        return {
          ok: true,
          payload: {
            id: 'clip-md-1',
            kind: msg.type === 'EXTRACT_ACTIVE_SELECTION' ? 'selection' : 'article-markdown',
            intent: msg.intent ?? 'save-note',
            sourceTitle: 'Guide Title',
            sourceUrl: 'https://docs.example.com/guide',
            capturedAtMs: 1_700_000_000_000,
            content: '# Guide Title\n\nClipped local content.',
          },
        };
      }),
      create: vi.fn(async (props: { url: string }) => ({ id: 99, url: props.url })),
    },
    idle: {
      setDetectionInterval: vi.fn(),
      onStateChanged: {
        addListener: vi.fn(cb => {
          idleStateListeners.push(cb);
        }),
      },
    },
    alarms: {
      create: vi.fn(),
      clear: vi.fn(async () => true),
      onAlarm: {
        addListener: vi.fn(cb => {
          alarmListeners.push(cb);
        }),
      },
    },
    storage: {
      session: sessionStorage,
      local: {
        get: vi.fn(async (keys: string | readonly string[]) => {
          if (typeof keys === 'string') {
            return localStore.has(keys) ? { [keys]: localStore.get(keys) } : {};
          }
          return Object.fromEntries(localStore.entries());
        }),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) {
            localStore.set(k, v);
          }
        }),
      },
    },
  };

  return {
    chromeApi,
    createdMenus,
    runtimeBroadcasts,
    sessionStorage,
    emitInstalled: (reason = 'install') => {
      for (const cb of installedListeners) cb({ reason });
    },
    emitMenuClick: (menuItemId: string, tab?: { id?: number; windowId?: number; url?: string }) => {
      for (const cb of menuClickedListeners) cb({ menuItemId }, tab);
    },
    emitCommand: (command: string, tab?: { id?: number; windowId?: number; url?: string }) => {
      for (const cb of commandListeners) cb(command, tab);
    },
    emitIdleState: (state: 'active' | 'idle' | 'locked') => {
      for (const cb of idleStateListeners) cb(state);
    },
    emitAlarm: (name: string) => {
      for (const cb of alarmListeners) cb({ name });
    },
    dispatchRuntimeMessage: (message: unknown) =>
      new Promise<unknown>(resolve => {
        let responded = false;
        const sendResponse = (res: unknown) => {
          responded = true;
          resolve(res);
        };
        for (const cb of [...runtimeMessageListeners]) {
          const isAsync = cb(message, {}, sendResponse);
          if (responded) return;
          if (isAsync === true) return;
        }
        resolve(undefined);
      }),
  };
}

describe('EXT03.04 MV3 background service worker', () => {
  afterEach(async () => {
    await clearAllStagedClips();
    vi.restoreAllMocks();
  });

  it('registers all MV3 listeners synchronously at startup with zero cold-boot network egress and creates 4 context menus onInstalled', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const harness = createMockChromeHarness();

    const controller = initBackgroundServiceWorker(harness.chromeApi, {
      createBroadcastChannel: () => null,
      webStorage: null,
    });

    expect(harness.chromeApi.runtime.onInstalled.addListener).toHaveBeenCalledTimes(1);
    expect(harness.chromeApi.contextMenus.onClicked.addListener).toHaveBeenCalledTimes(1);
    expect(harness.chromeApi.commands.onCommand.addListener).toHaveBeenCalledTimes(1);
    expect(harness.chromeApi.runtime.onMessage.addListener).toHaveBeenCalled();
    expect(harness.chromeApi.idle.onStateChanged.addListener).toHaveBeenCalledTimes(1);
    expect(harness.chromeApi.alarms.onAlarm.addListener).toHaveBeenCalledTimes(1);
    expect(harness.chromeApi.sidePanel?.setPanelBehavior).toHaveBeenCalledWith({
      openPanelOnActionClick: false,
    });
    expect(harness.chromeApi.idle?.setDetectionInterval).toHaveBeenCalledWith(
      IDLE_DETECTION_INTERVAL_SECONDS,
    );
    expect(fetchSpy).not.toHaveBeenCalled();

    harness.emitInstalled('install');
    await vi.waitFor(() => {
      expect(harness.createdMenus).toHaveLength(4);
    });

    expect(harness.createdMenus.map(m => m.id)).toEqual([
      CONTEXT_MENU_IDS.SAVE_SELECTION,
      CONTEXT_MENU_IDS.ASK_SELECTION,
      CONTEXT_MENU_IDS.CLIP_PAGE,
      CONTEXT_MENU_IDS.ANALYZE_TABLE,
    ]);
    expect(harness.createdMenus[0]?.contexts).toEqual(['selection']);
    expect(harness.createdMenus[2]?.contexts).toEqual(['page']);

    // Direct registerExtensionContextMenus verification
    await registerExtensionContextMenus(harness.chromeApi.contextMenus);
    expect(harness.createdMenus).toHaveLength(4);

    controller.dispose();
  });

  it('executes active-tab executeScript -> enqueueClip -> broadcast CLIP_STAGED -> sidePanel.open / workspace tab', async () => {
    const harness = createMockChromeHarness();
    const controller = initBackgroundServiceWorker(harness.chromeApi, {
      createBroadcastChannel: () => null,
      webStorage: null,
    });

    harness.emitMenuClick(CONTEXT_MENU_IDS.CLIP_PAGE, {
      id: 42,
      windowId: 7,
      url: 'https://docs.example.com/guide',
    });

    await vi.waitFor(() => {
      expect(harness.chromeApi.sidePanel?.open).toHaveBeenCalledWith({ windowId: 7 });
    });

    expect(harness.chromeApi.scripting?.executeScript).toHaveBeenCalledWith({
      target: { tabId: 42 },
      files: ['content-clipper.js'],
    });
    expect(harness.chromeApi.tabs?.sendMessage).toHaveBeenCalledWith(42, {
      schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
      type: 'EXTRACT_ACTIVE_PAGE',
      intent: 'save-note',
    });

    const stagedAfterPage = await peekPendingClips({ storage: harness.sessionStorage });
    expect(stagedAfterPage).toHaveLength(1);
    expect(stagedAfterPage[0]?.id).toBe('clip-md-1');
    expect(harness.runtimeBroadcasts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
          type: 'CLIP_STAGED',
          clipId: 'clip-md-1',
          kind: 'article-markdown',
          intent: 'save-note',
        }),
      ]),
    );

    // Table extraction opens Studio analytics tab
    harness.emitMenuClick(CONTEXT_MENU_IDS.ANALYZE_TABLE, {
      id: 42,
      windowId: 7,
      url: 'https://docs.example.com/guide',
    });

    await vi.waitFor(() => {
      expect(harness.chromeApi.tabs?.create).toHaveBeenCalledWith({
        url: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/workspace.html?section=analytics&clipId=clip-table-1',
      });
    });

    controller.dispose();
  });

  it('triggers monotonic VAULT_STATE_CHANGED lock broadcasts on lock-vault-now command, idle locked, auto-lock alarm, and VAULT_LOCK_NOW message', async () => {
    const harness = createMockChromeHarness();
    const controller = initBackgroundServiceWorker(harness.chromeApi, {
      createBroadcastChannel: () => null,
      webStorage: null,
    });

    expect(controller.getSnapshot().vaultLocked).toBe(true);
    expect(controller.getSnapshot().lockEpoch).toBe(0);

    // 1. Keyboard command lock-vault-now
    harness.emitCommand('lock-vault-now');
    expect(controller.getSnapshot().lockEpoch).toBe(1);
    expect(controller.getSnapshot().vaultLocked).toBe(true);

    // 2. Idle state locked
    harness.emitIdleState('locked');
    expect(controller.getSnapshot().lockEpoch).toBe(2);

    // 3. Auto-lock alarm
    harness.emitAlarm(AUTO_LOCK_ALARM_NAME);
    expect(controller.getSnapshot().lockEpoch).toBe(3);

    // 4. Runtime VAULT_LOCK_NOW message
    const lockRes = (await harness.dispatchRuntimeMessage({
      schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
      type: 'VAULT_LOCK_NOW',
      reason: 'popup-button',
    })) as { ok: boolean; snapshot: { lockEpoch: number; vaultLocked: boolean } };

    expect(lockRes.ok).toBe(true);
    expect(lockRes.snapshot.lockEpoch).toBe(4);
    expect(lockRes.snapshot.vaultLocked).toBe(true);

    const vaultEvents = harness.runtimeBroadcasts.filter(
      (msg): msg is { type: string; lockEpoch: number; vaultLocked: boolean } =>
        typeof msg === 'object' &&
        msg !== null &&
        (msg as { type?: string }).type === 'VAULT_STATE_CHANGED',
    );
    expect(vaultEvents.map(e => e.lockEpoch)).toEqual([1, 2, 3, 4]);

    controller.dispose();
  });

  it('handles restricted chrome:// tabs and invalid runtime messages gracefully without unhandled rejections', async () => {
    const harness = createMockChromeHarness();
    const controller = initBackgroundServiceWorker(harness.chromeApi, {
      createBroadcastChannel: () => null,
      webStorage: null,
    });

    vi.mocked(harness.chromeApi.scripting!.executeScript!).mockRejectedValueOnce(
      new Error('Cannot access a chrome:// URL'),
    );
    const injectionFailedRes = await harness.dispatchRuntimeMessage({
      schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
      type: 'CLIP_ACTIVE_PAGE',
      tabId: 10,
    });
    expect(injectionFailedRes).toEqual({
      ok: false,
      errorCode: 'SCRIPT_INJECTION_FAILED',
    });

    vi.mocked(harness.chromeApi.tabs!.query!).mockResolvedValueOnce([
      { id: 10, windowId: 1, url: 'chrome://settings' },
    ]);
    const restrictedActiveRes = await harness.dispatchRuntimeMessage({
      schemaVersion: EXTENSION_MESSAGE_SCHEMA_VERSION,
      type: 'CLIP_ACTIVE_PAGE',
    });
    expect(restrictedActiveRes).toEqual({
      ok: false,
      errorCode: 'RESTRICTED_ORIGIN',
    });

    const invalidRes = await harness.dispatchRuntimeMessage({ bogus: true });
    expect(invalidRes).toEqual({
      ok: false,
      errorCode: 'INVALID_MESSAGE',
    });

    // Rejects messages sent from web-page tab contexts (sender.tab defined)
    const tabSenderRes = await new Promise<unknown>(resolve => {
      const listener = vi.mocked(harness.chromeApi.runtime.onMessage.addListener).mock.calls.at(-1)?.[0];
      listener?.(
        { schemaVersion: 1, type: 'PING_BACKGROUND' },
        { tab: { id: 99 } },
        resolve,
      );
    });
    expect(tabSenderRes).toEqual({
      ok: false,
      errorCode: 'UNAUTHORIZED_SENDER',
    });

    // Normalizes legacy 'workspace.html#analytics' route in OPEN_STUDIO_TAB
    await harness.dispatchRuntimeMessage({
      schemaVersion: 1,
      type: 'OPEN_STUDIO_TAB',
      route: 'workspace.html#analytics',
      clipId: 'clip-norm-1',
    });
    expect(harness.chromeApi.tabs?.create).toHaveBeenCalledWith({
      url: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/workspace.html?section=analytics&clipId=clip-norm-1',
    });

    // CrossViewCoordinator unlock/lock events schedule and clear auto-lock alarm via EC01
    const peerCoordinator = createCrossViewCoordinator({
      surface: 'sidepanel',
      runtime: {
        sendMessage: msg => harness.dispatchRuntimeMessage(msg),
      },
      webStorage: null,
      createBroadcastChannel: () => null,
    });
    peerCoordinator.broadcastVaultUnlocked();
    await vi.waitFor(() => {
      expect(harness.chromeApi.alarms.create).toHaveBeenCalled();
    });
    peerCoordinator.broadcastVaultLock();
    await vi.waitFor(() => {
      expect(harness.chromeApi.alarms.clear).toHaveBeenCalled();
    });
    peerCoordinator.dispose();

    controller.dispose();
  });
});
