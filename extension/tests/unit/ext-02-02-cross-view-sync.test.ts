// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseExtensionBusEvent } from '../../src/contracts/messages';
import {
  CROSS_VIEW_STORAGE_KEY,
  EXTENSION_BUS_CHANNEL_NAME,
  createCrossViewCoordinator,
  type CrossViewSnapshot,
} from '../../src/host/cross-view-sync';

describe('EXT02.02 — Cross-Surface BroadcastChannel + chrome.runtime Vault Coordinator (EC05)', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  beforeEach(() => {
    globalThis.localStorage.clear();
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.localStorage.clear();
    if (originalChrome !== undefined) {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    } else {
      delete (globalThis as { chrome?: unknown }).chrome;
    }
  });

  it('starts cold-boot surfaces with vaultLocked === true, deviceOnly === true, lockEpoch === 0, and system theme', () => {
    const popup = createCrossViewCoordinator({ surface: 'popup' });
    const sidePanel = createCrossViewCoordinator({ surface: 'sidepanel' });

    try {
      const snap1 = popup.getSnapshot();
      const snap2 = sidePanel.getSnapshot();

      expect(snap1).toEqual({
        lockEpoch: 0,
        vaultLocked: true,
        deviceOnly: true,
        themePreference: 'system',
      });
      expect(snap2).toEqual(snap1);
      // Referential stability for React 19 useSyncExternalStore
      expect(popup.getSnapshot()).toBe(snap1);
    } finally {
      popup.dispose();
      sidePanel.dispose();
    }
  });

  it('synchronizes unlock, monotonic broadcastVaultLock(), deviceOnly, and theme across Popup and SidePanel within one turn', async () => {
    const popupEvents: CrossViewSnapshot[] = [];
    const sidePanelEvents: CrossViewSnapshot[] = [];

    const popup = createCrossViewCoordinator({ surface: 'popup' });
    const sidePanel = createCrossViewCoordinator({ surface: 'sidepanel' });

    const unsubPopup = popup.subscribe(snapshot => popupEvents.push(snapshot));
    const unsubSidePanel = sidePanel.subscribe(snapshot => sidePanelEvents.push(snapshot));

    try {
      // Unlock from SidePanel
      sidePanel.broadcastVaultUnlocked();
      expect(sidePanel.getSnapshot().vaultLocked).toBe(false);
      expect(sidePanel.getSnapshot().lockEpoch).toBe(0);

      await vi.waitFor(() => {
        expect(popup.getSnapshot().vaultLocked).toBe(false);
      });
      expect(popup.getSnapshot().lockEpoch).toBe(0);

      // Lock from Popup — must monotonically increment lockEpoch across both instances
      popup.broadcastVaultLock();
      expect(popup.getSnapshot()).toEqual({
        lockEpoch: 1,
        vaultLocked: true,
        deviceOnly: true,
        themePreference: 'system',
      });

      await vi.waitFor(() => {
        expect(sidePanel.getSnapshot().vaultLocked).toBe(true);
        expect(sidePanel.getSnapshot().lockEpoch).toBe(1);
      });

      // Second lock increments lockEpoch again (1 -> 2)
      sidePanel.broadcastVaultLock();
      expect(sidePanel.getSnapshot().lockEpoch).toBe(2);
      await vi.waitFor(() => {
        expect(popup.getSnapshot().lockEpoch).toBe(2);
      });

      // Synchronize deviceOnly and themePreference
      popup.broadcastDeviceOnly(false);
      popup.broadcastTheme('dark');

      await vi.waitFor(() => {
        expect(sidePanel.getSnapshot().deviceOnly).toBe(false);
        expect(sidePanel.getSnapshot().themePreference).toBe('dark');
      });

      // Persisted state contains only non-sensitive posture fields
      const rawPersisted = globalThis.localStorage.getItem(CROSS_VIEW_STORAGE_KEY);
      expect(rawPersisted).not.toBeNull();
      const parsedPersisted = JSON.parse(rawPersisted ?? '{}') as Record<string, unknown>;
      expect(Object.keys(parsedPersisted).sort()).toEqual([
        'deviceOnly',
        'lockEpoch',
        'themePreference',
        'vaultLocked',
      ]);

      // Newly opened Studio Tab hydrates posture immediately
      const studio = createCrossViewCoordinator({ surface: 'workspace' });
      try {
        expect(studio.getSnapshot()).toEqual({
          lockEpoch: 2,
          vaultLocked: true,
          deviceOnly: false,
          themePreference: 'dark',
        });
      } finally {
        studio.dispose();
      }

      expect(popupEvents.length).toBeGreaterThanOrEqual(4);
      expect(sidePanelEvents.length).toBeGreaterThanOrEqual(4);
    } finally {
      unsubPopup();
      unsubSidePanel();
      popup.dispose();
      sidePanel.dispose();
    }
  });

  it('ignores malformed and stale lockEpoch unlock messages so delayed messages never re-open a locked Vault', async () => {
    const sidePanel = createCrossViewCoordinator({ surface: 'sidepanel' });
    const rawSender = new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME);

    try {
      sidePanel.broadcastVaultUnlocked();
      expect(sidePanel.getSnapshot().vaultLocked).toBe(false);

      // Lock advances lockEpoch to 1 -> 2
      sidePanel.broadcastVaultLock();
      sidePanel.broadcastVaultLock();
      expect(sidePanel.getSnapshot().lockEpoch).toBe(2);
      expect(sidePanel.getSnapshot().vaultLocked).toBe(true);

      // Inject delayed stale unlock message with lockEpoch = 1 (< 2)
      rawSender.postMessage({
        schemaVersion: 1,
        type: 'VAULT_STATE_CHANGED',
        senderId: 'delayed-peer',
        surface: 'popup',
        lockEpoch: 1,
        vaultLocked: false,
        deviceOnly: true,
        themePreference: 'system',
        emittedAtMs: Date.now() - 500,
      });

      // Inject malformed message and message with disallowed secret field
      rawSender.postMessage({
        schemaVersion: 1,
        type: 'VAULT_STATE_CHANGED',
        senderId: 'malformed-peer',
        lockEpoch: 'not-a-number',
        vaultLocked: false,
      });
      rawSender.postMessage({
        schemaVersion: 1,
        type: 'VAULT_STATE_CHANGED',
        senderId: 'secret-leak-attempt',
        surface: 'popup',
        lockEpoch: 5,
        vaultLocked: false,
        passphrase: 'forbidden-secret-field',
      });

      await new Promise(resolve => setTimeout(resolve, 30));

      expect(sidePanel.getSnapshot().vaultLocked).toBe(true);
      expect(sidePanel.getSnapshot().lockEpoch).toBe(2);
    } finally {
      rawSender.close();
      sidePanel.dispose();
    }
  });

  it('absorbs "Receiving end does not exist" from chrome.runtime.sendMessage, falls back to runtime.onMessage, and cleans up on dispose()', async () => {
    type RuntimeListener = (message: unknown) => void;
    const listeners = new Set<RuntimeListener>();
    const addListener = vi.fn((fn: RuntimeListener) => {
      listeners.add(fn);
    });
    const removeListener = vi.fn((fn: RuntimeListener) => {
      listeners.delete(fn);
    });
    const sendMessage = vi.fn(async (message: unknown) => {
      if (listeners.size <= 1) {
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      for (const listener of [...listeners]) {
        listener(message);
      }
    });
    const storageMap = new Map<string, unknown>();

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        sendMessage,
        onMessage: {
          addListener,
          removeListener,
        },
      },
      storage: {
        local: {
          get: vi.fn(async (key: string) =>
            storageMap.has(key) ? { [key]: storageMap.get(key) } : {},
          ),
          set: vi.fn(async (items: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(items)) {
              storageMap.set(k, v);
            }
          }),
        },
      },
    };

    // Single open view with BroadcastChannel disabled -> triggers "Receiving end does not exist"
    const soloPopup = createCrossViewCoordinator({
      surface: 'popup',
      createBroadcastChannel: () => null,
    });

    expect(() => soloPopup.broadcastVaultLock()).not.toThrow();
    expect(soloPopup.getSnapshot().lockEpoch).toBe(1);

    // Open a second view with BroadcastChannel disabled -> synchronizes via chrome.runtime fallback + chrome.storage.local
    const sidePanel = createCrossViewCoordinator({
      surface: 'sidepanel',
      createBroadcastChannel: () => null,
    });

    await vi.waitFor(() => {
      expect(sidePanel.getSnapshot().lockEpoch).toBe(1);
    });

    soloPopup.broadcastVaultUnlocked();
    await vi.waitFor(() => {
      expect(sidePanel.getSnapshot().vaultLocked).toBe(false);
    });

    sidePanel.broadcastVaultLock();
    await vi.waitFor(() => {
      expect(soloPopup.getSnapshot().vaultLocked).toBe(true);
      expect(soloPopup.getSnapshot().lockEpoch).toBe(2);
    });

    // Clean dispose unregisters listeners and stops processing further events
    expect(listeners.size).toBe(2);
    sidePanel.dispose();
    expect(removeListener).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(1);

    soloPopup.broadcastVaultLock();
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(soloPopup.getSnapshot().lockEpoch).toBe(3);
    // Disposed sidePanel remains frozen at epoch 2
    expect(sidePanel.getSnapshot().lockEpoch).toBe(2);

    soloPopup.dispose();
    expect(removeListener).toHaveBeenCalledTimes(2);
    expect(listeners.size).toBe(0);
  });

  it('emits EC01-compatible bus events, accepts EC01 locked/theme fields, and escalates wake-up locks over hydrated epochs', async () => {
    const emitted: unknown[] = [];
    const runtime = {
      sendMessage: vi.fn((msg: unknown) => {
        emitted.push(msg);
      }),
    };

    const persistedKey = {
      [CROSS_VIEW_STORAGE_KEY]: {
        lockEpoch: 5,
        vaultLocked: false,
        deviceOnly: true,
        themePreference: 'light',
      },
    };
    let resolveStorage!: (items: Record<string, unknown>) => void;
    const delayedStorage = {
      get: vi.fn(
        () =>
          new Promise<Record<string, unknown>>(resolve => {
            resolveStorage = resolve;
          }),
      ),
      set: vi.fn(async () => undefined),
    };

    const coordinator = createCrossViewCoordinator({
      surface: 'background',
      runtime,
      storageArea: delayedStorage,
      webStorage: null,
      createBroadcastChannel: () => null,
    });

    // Trigger lock before delayed chrome.storage.local hydration resolves
    coordinator.broadcastVaultLock();
    expect(coordinator.getSnapshot().lockEpoch).toBe(1);

    // Resolve delayed storage with higher epoch -> coordinator escalates lockEpoch to 6 and re-broadcasts
    resolveStorage(persistedKey);
    await vi.waitFor(() => {
      expect(coordinator.getSnapshot().lockEpoch).toBe(6);
      expect(coordinator.getSnapshot().vaultLocked).toBe(true);
    });

    coordinator.broadcastDeviceOnly(false);
    coordinator.broadcastTheme('dark');

    // Every emitted message passes canonical EC01 parseExtensionBusEvent
    expect(emitted.length).toBeGreaterThanOrEqual(4);
    for (const msg of emitted) {
      expect(parseExtensionBusEvent(msg).ok).toBe(true);
    }

    // Accepts canonical EC01 VAULT_STATE_CHANGED & THEME_PREFERENCE_CHANGED on BroadcastChannel
    const peer = createCrossViewCoordinator({
      surface: 'sidepanel',
      webStorage: null,
    });
    const rawChannel = new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME);
    try {
      rawChannel.postMessage({
        schemaVersion: 1,
        type: 'THEME_PREFERENCE_CHANGED',
        theme: 'dark',
        sourceSurface: 'popup',
      });
      rawChannel.postMessage({
        schemaVersion: 1,
        type: 'VAULT_STATE_CHANGED',
        locked: true,
        lockEpoch: 9,
        sourceSurface: 'background',
      });
      await vi.waitFor(() => {
        expect(peer.getSnapshot().themePreference).toBe('dark');
        expect(peer.getSnapshot().lockEpoch).toBe(9);
        expect(peer.getSnapshot().vaultLocked).toBe(true);
      });
    } finally {
      rawChannel.close();
      peer.dispose();
      coordinator.dispose();
    }
  });

  it('tracks per-field dirty flags and cold-boot Device Only enforcement across delayed storage hydration', async () => {
    globalThis.localStorage.setItem(
      CROSS_VIEW_STORAGE_KEY,
      JSON.stringify({
        lockEpoch: 3,
        vaultLocked: false,
        deviceOnly: false,
        themePreference: 'light',
      }),
    );

    let resolveStorage!: (items: Record<string, unknown>) => void;
    const setSpy = vi.fn(async () => undefined);
    const delayedStorage = {
      get: vi.fn(
        () =>
          new Promise<Record<string, unknown>>(resolve => {
            resolveStorage = resolve;
          }),
      ),
      set: setSpy,
    };

    const viewCoordinator = createCrossViewCoordinator({
      surface: 'sidepanel',
      storageArea: delayedStorage,
      createBroadcastChannel: () => null,
    });

    // Mutate only theme before chrome.storage.local resolves; stale localStorage deviceOnly/vaultLocked must not override stored cold-boot posture
    viewCoordinator.broadcastTheme('dark');
    resolveStorage({
      [CROSS_VIEW_STORAGE_KEY]: {
        lockEpoch: 4,
        vaultLocked: true,
        deviceOnly: true,
        themePreference: 'light',
      },
    });

    await vi.waitFor(() => {
      expect(viewCoordinator.getSnapshot()).toEqual({
        lockEpoch: 4,
        vaultLocked: true,
        deviceOnly: true,
        themePreference: 'dark',
      });
    });
    viewCoordinator.dispose();

    // Service worker pre-hydration broadcastDeviceOnly(true) still persists to storageArea
    let resolveSwStorage!: (items: Record<string, unknown>) => void;
    const swSetSpy = vi.fn(async () => undefined);
    const swCoordinator = createCrossViewCoordinator({
      surface: 'background',
      storageArea: {
        get: vi.fn(
          () =>
            new Promise<Record<string, unknown>>(resolve => {
              resolveSwStorage = resolve;
            }),
        ),
        set: swSetSpy,
      },
      webStorage: null,
      createBroadcastChannel: () => null,
    });

    swCoordinator.broadcastDeviceOnly(true);
    expect(swSetSpy).toHaveBeenCalled();

    resolveSwStorage({
      [CROSS_VIEW_STORAGE_KEY]: {
        lockEpoch: 2,
        vaultLocked: true,
        deviceOnly: false,
        themePreference: 'dark',
      },
    });

    await vi.waitFor(() => {
      expect(swCoordinator.getSnapshot()).toEqual({
        lockEpoch: 2,
        vaultLocked: true,
        deviceOnly: true,
        themePreference: 'dark',
      });
    });
    swCoordinator.dispose();
  });
});
