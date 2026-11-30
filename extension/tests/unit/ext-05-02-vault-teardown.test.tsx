// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  initBackgroundServiceWorker,
  type BackgroundChromeApi,
} from '../../src/background/service-worker';
import { EXTENSION_BUS_CHANNEL_NAME } from '../../src/contracts/messages';
import { clearAllStagedClips } from '../../src/host/clip-queue';
import {
  createCrossViewCoordinator,
  type CrossViewCoordinator,
} from '../../src/host/cross-view-sync';
import { PopupApp, type PopupChromeApi } from '../../src/popup/PopupApp';
import { SidePanelApp } from '../../src/sidepanel/SidePanelApp';
import { WorkspaceTabApp } from '../../src/workspace/WorkspaceTabApp';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function installWebLocksForJsdom(): void {
  Object.defineProperty(globalThis, 'isSecureContext', {
    configurable: true,
    value: true,
  });

  const queues = new Map<string, Promise<unknown>>();
  const locks = {
    request: (
      name: string,
      second: unknown,
      third?: (lock: unknown) => Promise<unknown>,
    ) => {
      const callback =
        typeof second === 'function'
          ? (second as (lock: unknown) => Promise<unknown>)
          : third;
      if (typeof callback !== 'function') {
        return Promise.resolve(undefined);
      }
      const options =
        typeof second === 'object' && second !== null
          ? (second as { signal?: AbortSignal })
          : undefined;
      const prev = queues.get(name) ?? Promise.resolve();
      const run = prev.then(async () => {
        if (options?.signal?.aborted) {
          throw new Error('AbortError');
        }
        return callback({});
      });
      queues.set(
        name,
        run.then(
          () => undefined,
          () => undefined,
        ),
      );
      return run;
    },
  };

  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: locks,
  });
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set;
  setter?.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
}

function findInputByLabel(container: HTMLElement, labelText: string): HTMLInputElement {
  const labels = Array.from(container.querySelectorAll('label'));
  const matching = labels.find(label => label.textContent?.trim() === labelText);
  if (!matching) {
    throw new Error(`Label "${labelText}" not found`);
  }
  const forId = matching.getAttribute('for');
  const input = forId
    ? (Array.from(container.querySelectorAll('input')).find(el => el.id === forId) ?? null)
    : (matching.querySelector('input') as HTMLInputElement | null);
  if (!input) {
    throw new Error(`Input for label "${labelText}" not found`);
  }
  return input;
}

function findTextareaByLabel(container: HTMLElement, labelText: string): HTMLTextAreaElement {
  const labels = Array.from(container.querySelectorAll('label'));
  const matching = labels.find(label => label.textContent?.trim() === labelText);
  if (!matching) {
    throw new Error(`Label "${labelText}" not found`);
  }
  const forId = matching.getAttribute('for');
  const textarea = forId
    ? (Array.from(container.querySelectorAll('textarea')).find(el => el.id === forId) ??
      null)
    : (matching.querySelector('textarea') as HTMLTextAreaElement | null);
  if (!textarea) {
    throw new Error(`Textarea for label "${labelText}" not found`);
  }
  return textarea;
}

function findButtonByText(container: HTMLElement, exactText: string): HTMLButtonElement {
  const button = Array.from(container.querySelectorAll('button')).find(
    btn => btn.textContent?.trim() === exactText,
  );
  if (!button) {
    throw new Error(`Button "${exactText}" not found`);
  }
  return button;
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await act(async () => {
      await Promise.resolve();
    });
    if (await predicate()) return;
    await new Promise(resolveTimer => setTimeout(resolveTimer, 15));
  }
  throw new Error('Timed out waiting for Vault multi-surface condition.');
}

function createPopupChromeStub(): PopupChromeApi {
  return {
    runtime: {
      getURL: (path: string) =>
        `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${path.replace(/^\/+/, '')}`,
      sendMessage: vi.fn(async () => ({ ok: true })),
    },
    tabs: {
      query: vi.fn(async () => [
        {
          id: 11,
          windowId: 3,
          url: 'https://docs.example.com/vault-test',
          title: 'Vault Test Tab',
        },
      ]),
      create: vi.fn(async () => ({ id: 12 })),
    },
    sidePanel: {
      open: vi.fn(async () => undefined),
    },
  };
}

function createBackgroundHarness() {
  const idleListeners: Array<(state: 'active' | 'idle' | 'locked') => void> = [];
  const alarmListeners: Array<(alarm: { name: string }) => void> = [];

  const chromeApi: BackgroundChromeApi = {
    runtime: {
      getURL: (path: string) =>
        `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${path.replace(/^\/+/, '')}`,
      sendMessage: vi.fn(async () => undefined),
      onInstalled: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    contextMenus: {
      removeAll: vi.fn(async () => undefined),
      create: vi.fn(),
      onClicked: { addListener: vi.fn() },
    },
    commands: {
      onCommand: { addListener: vi.fn() },
    },
    sidePanel: {
      setPanelBehavior: vi.fn(async () => undefined),
      open: vi.fn(async () => undefined),
    },
    scripting: {
      executeScript: vi.fn(async () => []),
    },
    tabs: {
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async () => undefined),
      create: vi.fn(async () => undefined),
    },
    idle: {
      setDetectionInterval: vi.fn(),
      onStateChanged: {
        addListener: cb => {
          idleListeners.push(cb);
        },
      },
    },
    alarms: {
      create: vi.fn(),
      clear: vi.fn(async () => true),
      onAlarm: {
        addListener: cb => {
          alarmListeners.push(cb);
        },
      },
    },
  };

  return {
    chromeApi,
    emitIdleState(state: 'active' | 'idle' | 'locked') {
      for (const listener of [...idleListeners]) {
        listener(state);
      }
    },
  };
}

describe('EXT05.02 — Multi-Surface Cross-View Vault Lock & Zero Locked-DOM Leakage (ET07)', () => {
  let popupEl: HTMLDivElement;
  let sidepanelEl: HTMLDivElement;
  let workspaceEl: HTMLDivElement;
  let popupRoot: Root | null;
  let sidepanelRoot: Root | null;
  let workspaceRoot: Root | null;
  const coordinators: CrossViewCoordinator[] = [];
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  beforeEach(async () => {
    installWebLocksForJsdom();
    globalThis.localStorage.clear();
    await clearAllStagedClips();
    await Dexie.delete('vaultlens-knowledge');
    delete (globalThis as { chrome?: unknown }).chrome;
    window.history.replaceState(null, '', '/workspace.html?section=vault');

    popupEl = document.createElement('div');
    sidepanelEl = document.createElement('div');
    workspaceEl = document.createElement('div');
    document.body.append(popupEl, sidepanelEl, workspaceEl);

    popupRoot = createRoot(popupEl);
    sidepanelRoot = createRoot(sidepanelEl);
    workspaceRoot = createRoot(workspaceEl);
  });

  afterEach(async () => {
    await act(async () => {
      popupRoot?.unmount();
      sidepanelRoot?.unmount();
      workspaceRoot?.unmount();
    });
    popupRoot = null;
    sidepanelRoot = null;
    workspaceRoot = null;

    while (coordinators.length > 0) {
      coordinators.pop()?.dispose();
    }

    popupEl.remove();
    sidepanelEl.remove();
    workspaceEl.remove();

    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    globalThis.localStorage.clear();
    await clearAllStagedClips();
    await Dexie.delete('vaultlens-knowledge');
    window.history.replaceState(null, '', '/workspace.html');

    if (originalChrome !== undefined) {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    } else {
      delete (globalThis as { chrome?: unknown }).chrome;
    }
  });

  async function setupAndUnlockBothViews(
    passphrase: string,
    secretTitle: string,
    secretBody: string,
  ) {
    expect(typeof BroadcastChannel).toBe('function');

    const popupCoordinator = createCrossViewCoordinator({
      surface: 'popup',
      channelName: EXTENSION_BUS_CHANNEL_NAME,
      runtime: null,
      storageArea: null,
      webStorage: null,
    });
    const studioCoordinator = createCrossViewCoordinator({
      surface: 'workspace',
      channelName: EXTENSION_BUS_CHANNEL_NAME,
      runtime: null,
      storageArea: null,
      webStorage: null,
    });
    coordinators.push(popupCoordinator, studioCoordinator);

    const popupChrome = createPopupChromeStub();

    await act(async () => {
      popupRoot?.render(
        <PopupApp chromeApi={popupChrome} coordinator={popupCoordinator} />,
      );
      workspaceRoot?.render(<WorkspaceTabApp coordinator={studioCoordinator} />);
    });

    await waitForCondition(() => {
      const studioVaultReady =
        workspaceEl.querySelectorAll('#workspace-vault input[type="password"]').length >= 2;
      const popupReady =
        popupEl.querySelector('[data-testid="ext-privacy-pill"]') !== null;
      return studioVaultReady && popupReady;
    });

    // 1. Create Vault & save protected record in WorkspaceTabApp
    const studioVaultSection = workspaceEl.querySelector<HTMLElement>('#workspace-vault')!;
    const studioPwInputs = [
      ...studioVaultSection.querySelectorAll<HTMLInputElement>('input[type="password"]'),
    ];
    await act(async () => {
      setInputValue(studioPwInputs[0]!, passphrase);
      setInputValue(studioPwInputs[1]!, passphrase);
    });

    const createVaultBtn = findButtonByText(studioVaultSection, 'Create Vault');
    await act(async () => {
      createVaultBtn.click();
    });

    await waitForCondition(
      () => workspaceEl.querySelector('[data-testid="ext-lock-vault-btn"]') !== null,
    );

    const studioTitleInput = findInputByLabel(studioVaultSection, 'Title');
    const studioContentArea = findTextareaByLabel(studioVaultSection, 'Content');
    await act(async () => {
      setInputValue(studioTitleInput, secretTitle);
      setTextareaValue(studioContentArea, secretBody);
    });

    const saveVaultBtn = findButtonByText(studioVaultSection, 'Save encrypted record');
    await act(async () => {
      saveVaultBtn.click();
    });

    await waitForCondition(() => workspaceEl.innerHTML.includes(secretTitle));

    // 2. Mount SidePanelApp over the live BroadcastChannel + fake-indexeddb context and unlock its Vault view
    const sidepanelCoordinator = createCrossViewCoordinator({
      surface: 'sidepanel',
      channelName: EXTENSION_BUS_CHANNEL_NAME,
      runtime: null,
      storageArea: null,
      webStorage: null,
    });
    coordinators.push(sidepanelCoordinator);

    await act(async () => {
      sidepanelRoot?.render(<SidePanelApp coordinator={sidepanelCoordinator} />);
    });

    await waitForCondition(() => sidepanelEl.querySelector('#workspace-main') !== null);

    const sidepanelVaultBtn = sidepanelEl.querySelector<HTMLButtonElement>(
      'button[aria-label^="Vault"]',
    );
    expect(sidepanelVaultBtn).not.toBeNull();
    await act(async () => {
      sidepanelVaultBtn?.click();
    });

    await waitForCondition(
      () => sidepanelEl.querySelectorAll('input[type="password"]').length >= 1,
    );

    const sidepanelPwInput = findInputByLabel(sidepanelEl, 'Password');
    await act(async () => {
      setInputValue(sidepanelPwInput, passphrase);
    });

    const unlockBtn = findButtonByText(sidepanelEl, 'Unlock');
    await act(async () => {
      unlockBtn.click();
    });

    await waitForCondition(
      () =>
        sidepanelEl.querySelector('[data-testid="ext-lock-vault-btn"]') !== null &&
        sidepanelEl.innerHTML.includes(secretTitle),
    );

    return { popupCoordinator, sidepanelCoordinator, studioCoordinator };
  }

  it('ET07: clicking Lock Vault in PopupApp increments lockEpoch across SidePanelApp & WorkspaceTabApp and leaves 0 protected records/secrets in document.body.innerHTML', async () => {
    const passphrase = 'Correct-Horse-Multi-View-99!';
    const secretTitle = 'TOP_SECRET_PASSPORT_TITLE_0502';
    const secretBody = 'SENSITIVE_PASSPORT_SECRET_991122';

    const { popupCoordinator, sidepanelCoordinator, studioCoordinator } =
      await setupAndUnlockBothViews(passphrase, secretTitle, secretBody);

    // PopupApp observes unlocked posture and renders Lock Vault button
    await waitForCondition(
      () => popupEl.querySelector('[data-testid="ext-lock-vault-btn"]') !== null,
    );

    expect(popupCoordinator.getSnapshot().vaultLocked).toBe(false);
    expect(sidepanelCoordinator.getSnapshot().vaultLocked).toBe(false);
    expect(studioCoordinator.getSnapshot().vaultLocked).toBe(false);
    expect(workspaceEl.innerHTML).toContain(secretTitle);
    expect(sidepanelEl.innerHTML).toContain(secretTitle);

    const epochBeforeLock = studioCoordinator.getSnapshot().lockEpoch;

    // Click Lock Vault inside PopupApp
    const popupLockBtn = popupEl.querySelector<HTMLButtonElement>(
      '[data-testid="ext-lock-vault-btn"]',
    );
    expect(popupLockBtn).not.toBeNull();

    await act(async () => {
      popupLockBtn?.click();
    });

    await waitForCondition(
      () =>
        sidepanelCoordinator.getSnapshot().lockEpoch > epochBeforeLock &&
        studioCoordinator.getSnapshot().lockEpoch > epochBeforeLock &&
        sidepanelEl.querySelector('[data-testid="ext-lock-vault-btn"]') === null &&
        workspaceEl.querySelector('[data-testid="ext-lock-vault-btn"]') === null,
    );

    expect(popupCoordinator.getSnapshot().vaultLocked).toBe(true);
    expect(sidepanelCoordinator.getSnapshot().vaultLocked).toBe(true);
    expect(studioCoordinator.getSnapshot().vaultLocked).toBe(true);
    expect(popupCoordinator.getSnapshot().lockEpoch).toBe(epochBeforeLock + 1);
    expect(sidepanelCoordinator.getSnapshot().lockEpoch).toBe(epochBeforeLock + 1);
    expect(studioCoordinator.getSnapshot().lockEpoch).toBe(epochBeforeLock + 1);

    // Zero protected Vault record titles, secrets, counts, or unlocked list markup anywhere in document.body
    expect(document.body.innerHTML).not.toContain(secretTitle);
    expect(document.body.innerHTML).not.toContain(secretBody);
    expect(document.body.innerHTML).not.toContain('Protected records');
    expect(document.body.querySelectorAll('[data-testid="ext-lock-vault-btn"]')).toHaveLength(0);
  }, 20_000);

  it('ET07: firing background idle lock increments lockEpoch across PopupApp, SidePanelApp, and WorkspaceTabApp and scrubs all unlocked Vault DOM', async () => {
    const bgHarness = createBackgroundHarness();
    const bgController = initBackgroundServiceWorker(bgHarness.chromeApi, {
      webStorage: null,
    });

    try {
      const passphrase = 'Idle-Lock-Cross-Surface-88!';
      const secretTitle = 'TOP_SECRET_API_CREDENTIAL_0502';
      const secretBody = 'SENSITIVE_TOKEN_PAYLOAD_774411';

      const { popupCoordinator, sidepanelCoordinator, studioCoordinator } =
        await setupAndUnlockBothViews(passphrase, secretTitle, secretBody);

      await waitForCondition(
        () =>
          popupEl.querySelector('[data-testid="ext-lock-vault-btn"]') !== null &&
          sidepanelEl.innerHTML.includes(secretTitle) &&
          workspaceEl.innerHTML.includes(secretTitle),
      );

      const epochBeforeIdle = studioCoordinator.getSnapshot().lockEpoch;

      // Trigger chrome.idle.onStateChanged('idle') in the MV3 background service worker
      await act(async () => {
        bgHarness.emitIdleState('idle');
      });

      await waitForCondition(
        () =>
          bgController.getSnapshot().lockEpoch > epochBeforeIdle &&
          popupCoordinator.getSnapshot().lockEpoch > epochBeforeIdle &&
          sidepanelCoordinator.getSnapshot().lockEpoch > epochBeforeIdle &&
          studioCoordinator.getSnapshot().lockEpoch > epochBeforeIdle &&
          sidepanelEl.querySelector('[data-testid="ext-lock-vault-btn"]') === null &&
          workspaceEl.querySelector('[data-testid="ext-lock-vault-btn"]') === null &&
          popupEl.querySelector('[data-testid="ext-lock-vault-btn"]') === null,
      );

      expect(bgController.getSnapshot().vaultLocked).toBe(true);
      expect(popupCoordinator.getSnapshot().vaultLocked).toBe(true);
      expect(sidepanelCoordinator.getSnapshot().vaultLocked).toBe(true);
      expect(studioCoordinator.getSnapshot().vaultLocked).toBe(true);

      expect(document.body.innerHTML).not.toContain(secretTitle);
      expect(document.body.innerHTML).not.toContain(secretBody);
      expect(document.body.innerHTML).not.toContain('Protected records');
      expect(
        document.body.querySelectorAll('[data-testid="ext-lock-vault-btn"]'),
      ).toHaveLength(0);
    } finally {
      bgController.dispose();
    }
  }, 20_000);
});
