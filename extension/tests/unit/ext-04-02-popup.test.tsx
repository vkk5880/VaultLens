// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllStagedClips, peekPendingClips, type ClipSessionStorageArea } from '../../src/host/clip-queue';
import {
  createCrossViewCoordinator,
  type BroadcastChannelLike,
  type ChromeStorageAreaLike,
} from '../../src/host/cross-view-sync';
import { PopupApp, type PopupChromeApi } from '../../src/popup/PopupApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const currentDir = dirname(fileURLToPath(import.meta.url));
const popupHtmlPath = resolve(currentDir, '../../popup.html');

function createFakeBroadcastBus() {
  const channels = new Map<string, Set<BroadcastChannelLike>>();
  const createBroadcastChannel = (name: string): BroadcastChannelLike => {
    let bucket = channels.get(name);
    if (!bucket) {
      bucket = new Set();
      channels.set(name, bucket);
    }
    const channel: BroadcastChannelLike = {
      onmessage: null,
      postMessage(message: unknown) {
        const snapshot = [...(channels.get(name) ?? [])];
        for (const peer of snapshot) {
          if (peer !== channel && peer.onmessage) {
            peer.onmessage({ data: structuredClone(message) } as MessageEvent<unknown>);
          }
        }
      },
      close() {
        channels.get(name)?.delete(channel);
      },
    };
    bucket.add(channel);
    return channel;
  };
  return { createBroadcastChannel };
}

function createFakeSessionStorage(): ClipSessionStorageArea {
  const map = new Map<string, unknown>();
  return {
    async get(keys) {
      if (keys === undefined || keys === null) {
        return Object.fromEntries(map.entries());
      }
      if (typeof keys === 'string') {
        return map.has(keys) ? { [keys]: structuredClone(map.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const k of keys) {
          if (map.has(k)) {
            out[k] = structuredClone(map.get(k));
          }
        }
        return out;
      }
      const out: Record<string, unknown> = { ...keys };
      for (const k of Object.keys(keys)) {
        if (map.has(k)) {
          out[k] = structuredClone(map.get(k));
        }
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        map.set(k, structuredClone(v));
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) {
        map.delete(k);
      }
    },
  };
}

function createFakeLocalStorageArea(): ChromeStorageAreaLike {
  const store = new Map<string, unknown>();
  return {
    async get(keys) {
      if (typeof keys === 'string') {
        return store.has(keys) ? { [keys]: structuredClone(store.get(keys)) } : {};
      }
      const out: Record<string, unknown> = {};
      for (const k of keys) {
        if (store.has(k)) {
          out[k] = structuredClone(store.get(k));
        }
      }
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) {
        store.set(k, structuredClone(v));
      }
    },
  };
}

function createMockPopupChrome(options?: {
  tabUrl?: string;
  tabTitle?: string;
  tabId?: number;
  windowId?: number;
  sendMessageImpl?: (message: unknown) => Promise<unknown>;
}) {
  const runtimeListeners = new Set<(message: unknown) => void>();
  const sentMessages: unknown[] = [];
  const sidePanelOpen = vi.fn(async () => undefined);
  const tabsCreate = vi.fn(async () => ({ id: 404 }));
  const tabsQuery = vi.fn(async () => [
    {
      id: options?.tabId ?? 42,
      windowId: options?.windowId ?? 7,
      url: options?.tabUrl ?? 'https://docs.example.com/guide?token=secret123#section',
      title: options?.tabTitle ?? 'Example Architecture Guide',
    },
  ]);

  const sendMessage = vi.fn(async (message: unknown) => {
    sentMessages.push(message);
    if (options?.sendMessageImpl) {
      return options.sendMessageImpl(message);
    }
    return { ok: true };
  });

  const sessionStorage = createFakeSessionStorage();
  const localStorageArea = createFakeLocalStorageArea();

  const chromeApi: PopupChromeApi = {
    runtime: {
      sendMessage,
      getURL: (path: string) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${path}`,
      onMessage: {
        addListener(cb) {
          runtimeListeners.add(cb);
        },
        removeListener(cb) {
          runtimeListeners.delete(cb);
        },
      },
    },
    tabs: {
      query: tabsQuery,
      create: tabsCreate,
    },
    sidePanel: {
      open: sidePanelOpen,
    },
    storage: {
      local: localStorageArea,
      session: sessionStorage,
    },
  };

  return {
    chromeApi,
    sentMessages,
    sendMessage,
    sidePanelOpen,
    tabsCreate,
    tabsQuery,
    sessionStorage,
    localStorageArea,
    runtimeListeners,
  };
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('EXT04.02 — Quick-Action Toolbar Popup (popup.html + PopupApp)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    localStorage.clear();
    await clearAllStagedClips();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    act(() => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
    await clearAllStagedClips();
    vi.restoreAllMocks();
  });

  it('ships valid CSP-safe popup.html and boots with Device Only ON and zero Vault record leakage', async () => {
    expect(existsSync(popupHtmlPath)).toBe(true);
    const html = readFileSync(popupHtmlPath, 'utf8');
    expect(html).toContain('src="./src/popup/main.tsx"');
    expect(html).not.toMatch(/<script(?![^>]*src=)[^>]*>/i);
    expect(html).not.toMatch(/https?:\/\//i);

    const mock = createMockPopupChrome();
    const bus = createFakeBroadcastBus();
    const coordinator = createCrossViewCoordinator({
      surface: 'popup',
      createBroadcastChannel: bus.createBroadcastChannel,
      runtime: mock.chromeApi.runtime,
      storageArea: mock.localStorageArea,
      webStorage: null,
    });

    await act(async () => {
      root.render(
        <PopupApp
          chromeApi={mock.chromeApi}
          coordinator={coordinator}
          clipStorage={mock.sessionStorage}
        />,
      );
    });

    const pill = container.querySelector('[data-testid="ext-privacy-pill"]') as HTMLButtonElement | null;
    expect(pill).not.toBeNull();
    expect(pill?.textContent).toContain('Device Only');
    expect(pill?.getAttribute('aria-pressed')).toBe('true');

    // No lock button while locked; zero Vault titles/counts/snippets in Popup DOM
    expect(container.querySelector('[data-testid="ext-lock-vault-btn"]')).toBeNull();
    expect(container.textContent).not.toMatch(/vault records|unlocked notes/i);

    // Toggle Device Only -> Hybrid Ready
    await act(async () => {
      pill?.click();
    });

    expect(pill?.textContent).toContain('Hybrid Ready');
    expect(pill?.getAttribute('aria-pressed')).toBe('false');
    expect(coordinator.getSnapshot().deviceOnly).toBe(false);

    coordinator.dispose();
  });

  it('dispatches Clip Selection, Clip Page, and Clip Table messages for the active http(s) tab', async () => {
    const mock = createMockPopupChrome({
      tabId: 19,
      windowId: 5,
      tabUrl: 'https://reports.example.com/q4',
      tabTitle: 'Q4 Financial Table',
    });
    const bus = createFakeBroadcastBus();
    const coordinator = createCrossViewCoordinator({
      surface: 'popup',
      createBroadcastChannel: bus.createBroadcastChannel,
      runtime: mock.chromeApi.runtime,
      storageArea: mock.localStorageArea,
      webStorage: null,
    });

    await act(async () => {
      root.render(
        <PopupApp
          chromeApi={mock.chromeApi}
          coordinator={coordinator}
          clipStorage={mock.sessionStorage}
        />,
      );
    });

    const clipSelectionBtn = container.querySelector(
      '[data-testid="popup-clip-selection-btn"]',
    ) as HTMLButtonElement;
    const clipPageBtn = container.querySelector(
      '[data-testid="popup-clip-page-btn"]',
    ) as HTMLButtonElement;
    const clipTableBtn = container.querySelector(
      '[data-testid="popup-clip-table-btn"]',
    ) as HTMLButtonElement;

    expect(clipSelectionBtn.disabled).toBe(false);
    expect(clipPageBtn.disabled).toBe(false);
    expect(clipTableBtn.disabled).toBe(false);

    await act(async () => {
      clipSelectionBtn.click();
    });
    await act(async () => {
      clipPageBtn.click();
    });
    await act(async () => {
      clipTableBtn.click();
    });

    expect(mock.sentMessages).toEqual(
      expect.arrayContaining([
        { schemaVersion: 1, type: 'CLIP_ACTIVE_SELECTION', intent: 'save-note', tabId: 19 },
        { schemaVersion: 1, type: 'CLIP_ACTIVE_PAGE', intent: 'save-note', tabId: 19 },
        { schemaVersion: 1, type: 'CLIP_ACTIVE_TABLES', intent: 'analyze-csv', tabId: 19 },
      ]),
    );

    const statusEl = container.querySelector('[data-testid="ext-surface-status"]');
    expect(statusEl?.textContent).toContain('Table');

    coordinator.dispose();
  });

  it('stages Quick Ask payload in clip-queue.ts and calls chrome.sidePanel.open({ windowId }) directly on submit', async () => {
    const mock = createMockPopupChrome({
      tabId: 88,
      windowId: 14,
      tabUrl: 'https://example.com/research?token=omit-me#top',
      tabTitle: 'Research Notes',
    });
    const bus = createFakeBroadcastBus();
    const coordinator = createCrossViewCoordinator({
      surface: 'popup',
      createBroadcastChannel: bus.createBroadcastChannel,
      runtime: mock.chromeApi.runtime,
      storageArea: mock.localStorageArea,
      webStorage: null,
    });

    await act(async () => {
      root.render(
        <PopupApp
          chromeApi={mock.chromeApi}
          coordinator={coordinator}
          clipStorage={mock.sessionStorage}
        />,
      );
    });

    const input = container.querySelector(
      '[data-testid="popup-quick-ask-input"]',
    ) as HTMLTextAreaElement;
    const includePageToggle = container.querySelector(
      '[data-testid="popup-quick-ask-include-page"]',
    ) as HTMLInputElement;
    const submitBtn = container.querySelector(
      '[data-testid="popup-quick-ask-submit"]',
    ) as HTMLButtonElement;

    expect(input).not.toBeNull();
    expect(includePageToggle).not.toBeNull();
    expect(submitBtn).not.toBeNull();

    await act(async () => {
      setInputValue(input, 'Summarize the privacy guarantees on this page');
      includePageToggle.click();
    });

    await act(async () => {
      submitBtn.click();
    });

    const staged = await peekPendingClips({ storage: mock.sessionStorage });
    expect(staged).toHaveLength(1);
    expect(staged[0]?.intent).toBe('ask-chat');
    expect(staged[0]?.content).toBe('Summarize the privacy guarantees on this page');
    expect(staged[0]?.sourceUrl).toBe('https://example.com/research');
    expect(staged[0]?.sourceTitle).toBe('Research Notes');

    expect(mock.sidePanelOpen).toHaveBeenCalledWith({ windowId: 14 });
    expect(mock.sentMessages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          schemaVersion: 1,
          type: 'CLIP_ACTIVE_PAGE',
          intent: 'ask-chat',
          tabId: 88,
        }),
        expect.objectContaining({
          schemaVersion: 1,
          type: 'CLIP_STAGED',
          intent: 'ask-chat',
          clipId: staged[0]?.id,
        }),
      ]),
    );

    coordinator.dispose();
  });

  it('launches Side Panel and Studio Tab, and broadcasts Lock Vault via cross-view-sync', async () => {
    const mock = createMockPopupChrome({ tabId: 3, windowId: 21 });
    const bus = createFakeBroadcastBus();
    const popupCoordinator = createCrossViewCoordinator({
      surface: 'popup',
      createBroadcastChannel: bus.createBroadcastChannel,
      runtime: mock.chromeApi.runtime,
      storageArea: mock.localStorageArea,
      webStorage: null,
    });
    const sidepanelCoordinator = createCrossViewCoordinator({
      surface: 'sidepanel',
      createBroadcastChannel: bus.createBroadcastChannel,
      runtime: mock.chromeApi.runtime,
      storageArea: mock.localStorageArea,
      webStorage: null,
    });

    // Unlock Vault in peer surface first
    sidepanelCoordinator.broadcastVaultUnlocked();
    expect(popupCoordinator.getSnapshot().vaultLocked).toBe(false);

    await act(async () => {
      root.render(
        <PopupApp
          chromeApi={mock.chromeApi}
          coordinator={popupCoordinator}
          clipStorage={mock.sessionStorage}
        />,
      );
    });

    const openSidePanelBtn = container.querySelector(
      '[data-testid="popup-open-sidepanel-btn"]',
    ) as HTMLButtonElement;
    const openStudioBtn = container.querySelector(
      '[data-testid="popup-open-studio-btn"]',
    ) as HTMLButtonElement;
    const lockVaultBtn = container.querySelector(
      '[data-testid="ext-lock-vault-btn"]',
    ) as HTMLButtonElement | null;

    expect(lockVaultBtn).not.toBeNull();

    await act(async () => {
      openSidePanelBtn.click();
    });
    expect(mock.sidePanelOpen).toHaveBeenCalledWith({ windowId: 21 });

    await act(async () => {
      openStudioBtn.click();
    });
    expect(mock.tabsCreate).toHaveBeenCalledWith({
      url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/workspace.html',
    });

    await act(async () => {
      lockVaultBtn?.click();
    });

    expect(popupCoordinator.getSnapshot().vaultLocked).toBe(true);
    expect(popupCoordinator.getSnapshot().lockEpoch).toBe(1);
    expect(sidepanelCoordinator.getSnapshot().vaultLocked).toBe(true);
    expect(sidepanelCoordinator.getSnapshot().lockEpoch).toBe(1);
    expect(container.querySelector('[data-testid="ext-lock-vault-btn"]')).toBeNull();

    popupCoordinator.dispose();
    sidepanelCoordinator.dispose();
  });

  it('disables active-tab clip actions with a friendly notice on restricted chrome:// URLs', async () => {
    const mock = createMockPopupChrome({
      tabId: 1,
      windowId: 2,
      tabUrl: 'chrome://extensions',
      tabTitle: 'Extensions',
    });
    const bus = createFakeBroadcastBus();
    const coordinator = createCrossViewCoordinator({
      surface: 'popup',
      createBroadcastChannel: bus.createBroadcastChannel,
      runtime: mock.chromeApi.runtime,
      storageArea: mock.localStorageArea,
      webStorage: null,
    });

    await act(async () => {
      root.render(
        <PopupApp
          chromeApi={mock.chromeApi}
          coordinator={coordinator}
          clipStorage={mock.sessionStorage}
        />,
      );
    });

    expect(container.textContent).toContain('Open an http(s) webpage to clip content');

    const clipSelectionBtn = container.querySelector(
      '[data-testid="popup-clip-selection-btn"]',
    ) as HTMLButtonElement;
    const clipPageBtn = container.querySelector(
      '[data-testid="popup-clip-page-btn"]',
    ) as HTMLButtonElement;
    const clipTableBtn = container.querySelector(
      '[data-testid="popup-clip-table-btn"]',
    ) as HTMLButtonElement;
    const includePageToggle = container.querySelector(
      '[data-testid="popup-quick-ask-include-page"]',
    ) as HTMLInputElement;

    expect(clipSelectionBtn.disabled).toBe(true);
    expect(clipPageBtn.disabled).toBe(true);
    expect(clipTableBtn.disabled).toBe(true);
    expect(includePageToggle.disabled).toBe(true);
    expect(
      (container.querySelector('[data-testid="ext-clip-page-btn"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (container.querySelector('[data-testid="ext-clip-table-btn"]') as HTMLButtonElement).disabled,
    ).toBe(true);

    // Side Panel launcher still works on chrome:// tabs
    const openSidePanelBtn = container.querySelector(
      '[data-testid="popup-open-sidepanel-btn"]',
    ) as HTMLButtonElement;
    expect(openSidePanelBtn.disabled).toBe(false);
    await act(async () => {
      openSidePanelBtn.click();
    });
    expect(mock.sidePanelOpen).toHaveBeenCalledWith({ windowId: 2 });

    coordinator.dispose();
  });
});
