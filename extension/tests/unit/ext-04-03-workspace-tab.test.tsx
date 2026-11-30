// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import Dexie from 'dexie';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeDb } from '@web/core/storage/db';
import type { ClipPayload } from '../../src/contracts/clip-payload';
import {
  clearAllStagedClips,
  enqueueClip,
  peekPendingClips,
} from '../../src/host/clip-queue';
import {
  createCrossViewCoordinator,
  type BroadcastChannelLike,
} from '../../src/host/cross-view-sync';
import type { ChromeIdentityApi } from '../../src/host/extension-auth';
import {
  WorkspaceTabApp,
  normalizeInitialStudioHash,
  parseWorkspaceDeepLink,
} from '../../src/workspace/WorkspaceTabApp';
import { mountWorkspaceTab } from '../../src/workspace/main';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const currentDir = dirname(fileURLToPath(import.meta.url));
const extensionRootDir = resolve(currentDir, '../..');
const workspaceHtmlPath = resolve(extensionRootDir, 'workspace.html');

function installWebLocksForJsdom(): void {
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
      const settled = run.then(
        () => undefined,
        () => undefined,
      );
      queues.set(name, settled);
      return run;
    },
  };
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: locks,
  });
}

function createInMemoryBroadcastHub() {
  const peers = new Map<string, Set<BroadcastChannelLike & { receive(data: unknown): void }>>();

  function createChannel(name: string): BroadcastChannelLike {
    let bucket = peers.get(name);
    if (!bucket) {
      bucket = new Set();
      peers.set(name, bucket);
    }
    let closed = false;
    const peer: BroadcastChannelLike & { receive(data: unknown): void } = {
      onmessage: null,
      postMessage(message: unknown) {
        if (closed) return;
        const activePeers = peers.get(name);
        if (!activePeers) return;
        for (const target of [...activePeers]) {
          if (target !== peer) {
            target.receive(structuredClone(message));
          }
        }
      },
      receive(data: unknown) {
        if (closed) return;
        peer.onmessage?.({ data } as MessageEvent<unknown>);
      },
      close() {
        closed = true;
        peer.onmessage = null;
        peers.get(name)?.delete(peer);
      },
    };
    bucket.add(peer);
    return peer;
  }

  return { createChannel };
}

async function waitForCondition(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await act(async () => {
      await Promise.resolve();
    });
    if (await predicate()) return;
    await new Promise(resolveTimer => setTimeout(resolveTimer, 15));
  }
  throw new Error('Timed out waiting for workspace condition.');
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLInputElement.prototype,
    'value',
  )?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function setTextareaValue(textarea: HTMLTextAreaElement, value: string): void {
  const nativeSetter = Object.getOwnPropertyDescriptor(
    window.HTMLTextAreaElement.prototype,
    'value',
  )?.set;
  nativeSetter?.call(textarea, value);
  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('EXT04.03 — Full Workspace & Artifact Studio Tab (workspace.html + WorkspaceTabApp)', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    Object.defineProperty(globalThis, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    installWebLocksForJsdom();
    await clearAllStagedClips();
    localStorage.clear();
    delete (globalThis as { chrome?: unknown }).chrome;
    window.history.replaceState(null, '', '/workspace.html');
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    await new Promise(resolveTimer => setTimeout(resolveTimer, 30));
    await clearAllStagedClips();
    localStorage.clear();
    delete (globalThis as { chrome?: unknown }).chrome;
    window.history.replaceState(null, '', '/workspace.html');
    vi.restoreAllMocks();
    await Dexie.delete('vaultlens-knowledge');
  });

  it('ships MV3-compliant workspace.html with zero inline/remote scripts and registers in Vite rollup inputs', () => {
    expect(existsSync(workspaceHtmlPath)).toBe(true);
    const html = readFileSync(workspaceHtmlPath, 'utf-8');

    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('<script type="module" src="./src/workspace/main.tsx"></script>');

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const scripts = [...doc.querySelectorAll('script')];
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.getAttribute('type')).toBe('module');
    expect(scripts[0]?.getAttribute('src')).toBe('./src/workspace/main.tsx');
    expect(scripts[0]?.textContent?.trim() ?? '').toBe('');
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);

    const manifest = JSON.parse(
      readFileSync(resolve(extensionRootDir, 'manifest.json'), 'utf-8'),
    ) as { options_page?: string };
    expect(manifest.options_page).toBe('workspace.html');
    expect(existsSync(resolve(extensionRootDir, 'src/workspace/main.tsx'))).toBe(true);
    expect(mountWorkspaceTab(null)).toBeNull();
  });

  it('launches directly into the productive workspace (never auto-navigating to #about unless explicitly requested) with zero cold-boot network egress', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // Non-#about marketing section hashes must be stripped before App mount
    window.history.replaceState(null, '', '/workspace.html?section=notes#features');
    expect(normalizeInitialStudioHash()).toBe('');
    expect(window.location.hash).toBe('');
    expect(parseWorkspaceDeepLink(window.location.search)).toEqual({
      section: 'notes',
      clipId: null,
    });

    await act(async () => {
      root.render(<WorkspaceTabApp />);
    });

    await waitForCondition(
      () => container.querySelector('#workspace-notes') !== null,
    );

    // ExtensionSurfaceBar surface="workspace" mounted above @web/app/App
    const bar = container.querySelector('header[data-surface="workspace"]');
    expect(bar).not.toBeNull();
    expect(
      container.querySelector('[data-testid="ext-privacy-pill"]')?.textContent,
    ).toContain('Device Only');

    // Productive workspace rendered, NOT #about marketing page
    expect(container.querySelector('#about-main')).toBeNull();
    expect(container.querySelector('#workspace-main')).not.toBeNull();
    expect(container.querySelector('#workspace-notes')).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();

    // Explicit #about hash is respected when requested
    await act(async () => {
      root.unmount();
    });
    window.history.replaceState(null, '', '/workspace.html#about');
    expect(normalizeInitialStudioHash()).toBe('#about');
    root = createRoot(container);
    await act(async () => {
      root.render(<WorkspaceTabApp />);
    });
    expect(container.querySelector('#about-main')).not.toBeNull();
  });

  it('ingests staged ?clipId CSV table and save-note payloads into canonical NORMAL storage and opens the deep-linked Analytics / Notes view', async () => {
    const csvClip: ClipPayload = {
      id: 'clip-csv-studio-1',
      kind: 'table-csv',
      intent: 'analyze-csv',
      sourceTitle: 'Cloud Spend Q4 Table',
      sourceUrl: 'https://finance.example.com/q4?token=strip_secret',
      capturedAtMs: Date.UTC(2026, 10, 30, 6, 30, 0),
      content: 'service,amount_usd\nCompute,1250.50\nStorage,410.25',
      rowCount: 2,
      columnCount: 2,
    };
    const noteClip: ClipPayload = {
      id: 'clip-note-studio-2',
      kind: 'article-markdown',
      intent: 'save-note',
      sourceTitle: 'Architecture Clip Note',
      sourceUrl: 'https://docs.example.com/mv3-architecture',
      capturedAtMs: Date.UTC(2026, 10, 30, 6, 31, 0),
      content: 'Keep extension surfaces strictly local by default.',
    };
    const chatClip: ClipPayload = {
      id: 'clip-chat-studio-3',
      kind: 'selection',
      intent: 'ask-chat',
      sourceTitle: 'Incident Triage Brief',
      sourceUrl: 'https://ops.example.com/postmortem',
      capturedAtMs: Date.UTC(2026, 10, 30, 6, 32, 0),
      content: 'Summarize the mitigation steps from this outage report.',
    };

    await enqueueClip(csvClip);
    await enqueueClip(noteClip);
    await enqueueClip(chatClip);

    window.history.replaceState(
      null,
      '',
      '/workspace.html?section=analytics&clipId=clip-csv-studio-1',
    );

    await act(async () => {
      root.render(<WorkspaceTabApp />);
    });

    await waitForCondition(() => {
      const analyticsSection = container.querySelector('#workspace-analytics');
      const surfaceStatus =
        container.querySelector('[data-testid="ext-surface-status"]')?.textContent ?? '';
      return Boolean(
        analyticsSection &&
          analyticsSection.textContent?.includes('Cloud Spend Q4 Table') &&
          surfaceStatus.includes('Cloud Spend Q4 Table'),
      );
    });

    // Wait for all 3 queued clips (CSV document, note, and prefilled chat) to commit
    await waitForCondition(async () => {
      const db = new KnowledgeDb();
      await db.open();
      try {
        return (await db.normalRecords.count()) >= 3;
      } finally {
        db.close();
      }
    });

    // Staged queue was drained cleanly
    expect(await peekPendingClips()).toEqual([]);

    // CSV document, note, and prefilled chat exist in NORMAL storage; zero VAULT envelopes written
    const checkDb = new KnowledgeDb();
    await checkDb.open();
    try {
      const storedRows = await checkDb.normalRecords.toArray();
      const titles = storedRows.map(r => r.value.payload.title);
      expect(titles).toContain('Cloud Spend Q4 Table');
      expect(titles).toContain('Architecture Clip Note');
      expect(titles).toContain('Clip: Incident Triage Brief');

      const csvDoc = storedRows.find(
        r => r.value.payload.title === 'Cloud Spend Q4 Table',
      );
      expect(csvDoc?.value.metadata.kind).toBe('document');
      expect(csvDoc?.value.payload.mime).toBe('text/csv');
      expect(csvDoc?.value.metadata.policy.storage).toBe('NORMAL');

      const drafts = await checkDb.drafts.toArray();
      expect(
        drafts.some(d => d.text.includes('Summarize the mitigation steps')),
      ).toBe(true);

      expect(await checkDb.vaultEnvelopes.count()).toBe(0);
    } finally {
      checkDb.close();
    }
  });

  it('enforces Device Only = ON gate on MV3 Chrome Identity sign-in and invokes signInWithChromeIdentity only after switching to Hybrid Ready', async () => {
    const getAuthToken = vi.fn(async () => ({ token: 'oauth-access-token-xyz' }));
    const mockIdentity: ChromeIdentityApi = {
      getAuthToken,
      launchWebAuthFlow: vi.fn(async () => undefined),
      getRedirectURL: () => 'https://abcdefghijklmnopabcdefghijklmnop.chromiumapp.org/',
      removeCachedAuthToken: vi.fn(async () => undefined),
    };

    const signInSpy = vi.fn(
      async (opts: { isDeviceOnly: () => boolean; identity?: ChromeIdentityApi }) => {
        if (opts.isDeviceOnly()) {
          throw new Error('POLICY_DENIED');
        }
        await opts.identity?.getAuthToken({ interactive: true });
        return {
          status: 'selected' as const,
          identity: {
            uid: 'uid-ext-user-1',
            provider: 'google.com' as const,
            anonymous: false as const,
          },
        };
      },
    );
    const signOutSpy = vi.fn(async () => undefined);

    window.history.replaceState(null, '', '/workspace.html?section=settings');

    await act(async () => {
      root.render(
        <WorkspaceTabApp
          chromeIdentity={mockIdentity}
          signInRunner={signInSpy}
          signOutRunner={signOutSpy}
        />,
      );
    });

    await waitForCondition(
      () => container.querySelector('[data-testid="ext-sync-auth-panel"]') !== null,
    );

    const signInBtn = container.querySelector(
      '[data-testid="ext-google-signin-btn"]',
    ) as HTMLButtonElement | null;
    const gateNote = container.querySelector('[data-testid="ext-google-signin-gate"]');

    expect(signInBtn).not.toBeNull();
    expect(signInBtn?.disabled).toBe(true);
    expect(gateNote?.textContent).toContain('Device Only');

    // Clicking while disabled does nothing
    await act(async () => {
      signInBtn?.click();
    });
    expect(signInSpy).not.toHaveBeenCalled();
    expect(getAuthToken).not.toHaveBeenCalled();

    // Explicitly switch off Device Only -> Hybrid Ready via ExtensionSurfaceBar
    const privacyPill = container.querySelector(
      '[data-testid="ext-privacy-pill"]',
    ) as HTMLButtonElement | null;
    expect(privacyPill).not.toBeNull();

    await act(async () => {
      privacyPill?.click();
    });

    await waitForCondition(() => signInBtn?.disabled === false);
    expect(privacyPill?.textContent).toContain('Hybrid Ready');

    // Now trigger MV3 Chrome Identity sign-in
    await act(async () => {
      signInBtn?.click();
    });

    await waitForCondition(
      () => container.querySelector('[data-testid="ext-google-signout-btn"]') !== null,
    );

    expect(signInSpy).toHaveBeenCalledTimes(1);
    expect(getAuthToken).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector('[data-testid="ext-sync-auth-status"]')?.textContent,
    ).toContain('Chrome Identity connected');

    // Re-enabling Device Only immediately disconnects Chrome Identity & disables sign-in again
    await act(async () => {
      privacyPill?.click();
    });

    await waitForCondition(() => {
      const refreshedBtn = container.querySelector(
        '[data-testid="ext-google-signin-btn"]',
      ) as HTMLButtonElement | null;
      return Boolean(refreshedBtn && refreshedBtn.disabled);
    });
    expect(signOutSpy).toHaveBeenCalledTimes(1);
  });

  it('tears down unlocked Vault DOM immediately when VAULT_STATE_CHANGED lock broadcast arrives from Popup or idle alarm (0 protected items)', async () => {
    const hub = createInMemoryBroadcastHub();
    const studioCoordinator = createCrossViewCoordinator({
      surface: 'workspace',
      createBroadcastChannel: hub.createChannel,
      webStorage: null,
    });
    const popupCoordinator = createCrossViewCoordinator({
      surface: 'popup',
      createBroadcastChannel: hub.createChannel,
      webStorage: null,
    });

    try {
      window.history.replaceState(null, '', '/workspace.html?section=vault');

      await act(async () => {
        root.render(<WorkspaceTabApp coordinator={studioCoordinator} />);
      });

      // Wait for Vault setup password fields in #workspace-vault
      await waitForCondition(() => {
        const vaultSection = container.querySelector('#workspace-vault');
        if (!vaultSection) return false;
        return vaultSection.querySelectorAll('input[type="password"]').length >= 2;
      });

      const vaultSection = container.querySelector('#workspace-vault')!;
      const pwInputs = [...vaultSection.querySelectorAll<HTMLInputElement>('input[type="password"]')];
      await act(async () => {
        setInputValue(pwInputs[0]!, 'CorrectHorseBatteryStaple!99');
        setInputValue(pwInputs[1]!, 'CorrectHorseBatteryStaple!99');
      });

      const setupSubmit = vaultSection.querySelector<HTMLButtonElement>('button[type="submit"]');
      expect(setupSubmit).not.toBeNull();

      await act(async () => {
        setupSubmit?.click();
      });

      // Wait for Vault to unlock and ExtensionSurfaceBar Lock Vault button to appear
      await waitForCondition(
        () => container.querySelector('[data-testid="ext-lock-vault-btn"]') !== null,
        8_000,
      );

      // Capture a protected Vault record inside the unlocked Vault UI
      const titleInput =
        [...container.querySelectorAll<HTMLInputElement>('#workspace-vault input')].find(
          el => el.type === 'text',
        ) ?? null;
      const bodyTextarea = container.querySelector<HTMLTextAreaElement>(
        '#workspace-vault textarea',
      );
      expect(titleInput).not.toBeNull();
      expect(bodyTextarea).not.toBeNull();

      await act(async () => {
        setInputValue(titleInput!, 'TOP_SECRET_VAULT_PASSPORT_42');
        setTextareaValue(bodyTextarea!, 'SENSITIVE_PASSPORT_NUMBER_998877');
      });

      const saveVaultFormBtn = container.querySelector<HTMLButtonElement>(
        '#workspace-vault button[type="submit"]',
      );
      expect(saveVaultFormBtn).not.toBeNull();

      await act(async () => {
        saveVaultFormBtn?.click();
      });

      await waitForCondition(() =>
        document.body.innerHTML.includes('TOP_SECRET_VAULT_PASSPORT_42'),
      );

      // Broadcast VAULT_STATE_CHANGED lock event from Popup surface
      await act(async () => {
        popupCoordinator.broadcastVaultLock();
      });

      // Immediately after the broadcast turn: zero protected Vault titles/secrets in DOM and Lock Vault button hidden
      expect(document.body.innerHTML).not.toContain('TOP_SECRET_VAULT_PASSPORT_42');
      expect(document.body.innerHTML).not.toContain('SENSITIVE_PASSPORT_NUMBER_998877');
      expect(container.querySelector('[data-testid="ext-lock-vault-btn"]')).toBeNull();
    } finally {
      studioCoordinator.dispose();
      popupCoordinator.dispose();
    }
  }, 15_000);

  it('preserves dark/light theme preference across Vault lock App remount', async () => {
    const coordinator = createCrossViewCoordinator({
      surface: 'workspace',
      webStorage: null,
    });
    coordinator.broadcastTheme('dark');

    try {
      await act(async () => {
        root.render(<WorkspaceTabApp coordinator={coordinator} />);
      });

      await waitForCondition(() => container.querySelector('#workspace-main') !== null);
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(coordinator.getSnapshot().themePreference).toBe('dark');

      // Simulate cross-view Vault lock remounting <App key={appMountKey}>
      await act(async () => {
        coordinator.broadcastVaultLock();
      });

      await waitForCondition(() => container.querySelector('#workspace-main') !== null);
      expect(coordinator.getSnapshot().themePreference).toBe('dark');
      expect(document.documentElement.dataset.theme).toBe('dark');
    } finally {
      coordinator.dispose();
    }
  });
});
