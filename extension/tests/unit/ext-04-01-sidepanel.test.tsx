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
import { EXTENSION_BUS_CHANNEL_NAME } from '../../src/contracts/messages';
import { clearAllStagedClips, enqueueClip, peekPendingClips } from '../../src/host/clip-queue';
import { createCrossViewCoordinator } from '../../src/host/cross-view-sync';
import { SidePanelApp } from '../../src/sidepanel/SidePanelApp';
import { mountSidePanelRoot } from '../../src/sidepanel/main';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const currentDir = dirname(fileURLToPath(import.meta.url));
const sidepanelHtmlPath = resolve(currentDir, '../../sidepanel.html');

function installWebLocksForJsdom(): void {
  Object.defineProperty(globalThis, 'isSecureContext', {
    configurable: true,
    value: true,
  });
  const locks = {
    request: (
      _name: string,
      second: unknown,
      third?: (lock: unknown) => Promise<unknown>,
    ) => {
      if (typeof second === 'function') {
        return (second as (lock: unknown) => Promise<unknown>)({});
      }
      if (typeof third === 'function') {
        return third({});
      }
      return Promise.resolve(undefined);
    },
  };
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: locks,
  });
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    input instanceof HTMLTextAreaElement
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
  descriptor?.set?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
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
    ? (Array.from(container.querySelectorAll('textarea')).find(el => el.id === forId) ?? null)
    : (matching.querySelector('textarea') as HTMLTextAreaElement | null);
  if (!textarea) {
    throw new Error(`Textarea for label "${labelText}" not found`);
  }
  return textarea;
}

describe('EXT04.01 — Chrome Side Panel Companion Surface (sidepanel.html + SidePanelApp)', () => {
  let container: HTMLDivElement;
  let root: Root | null;
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  beforeEach(async () => {
    installWebLocksForJsdom();
    globalThis.localStorage.clear();
    await clearAllStagedClips();
    await Dexie.delete('vaultlens-knowledge');
    delete (globalThis as { chrome?: unknown }).chrome;

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
    globalThis.localStorage.clear();
    await clearAllStagedClips();
    await Dexie.delete('vaultlens-knowledge');

    if (originalChrome !== undefined) {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    } else {
      delete (globalThis as { chrome?: unknown }).chrome;
    }
  });

  it('provides CSP-safe sidepanel.html with #root and module script ./src/sidepanel/main.tsx (zero inline or remote scripts)', () => {
    expect(existsSync(sidepanelHtmlPath)).toBe(true);
    const html = readFileSync(sidepanelHtmlPath, 'utf-8');

    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.getElementById('root')).not.toBeNull();

    const scripts = Array.from(doc.querySelectorAll('script'));
    expect(scripts).toHaveLength(1);
    expect(scripts[0]?.getAttribute('type')).toBe('module');
    expect(scripts[0]?.getAttribute('src')).toBe('./src/sidepanel/main.tsx');
    expect(scripts[0]?.textContent?.trim() ?? '').toBe('');
    expect(html).not.toMatch(/https?:\/\//i);
  });

  it('cold-boots in Device Only posture with zero external network calls and mounts real WorkspaceFrame + LocalKnowledge', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await act(async () => {
      root?.render(<SidePanelApp />);
    });

    const surfaceRoot = container.querySelector('[data-ext-surface="sidepanel"]');
    expect(surfaceRoot).not.toBeNull();

    const privacyPill = container.querySelector('[data-testid="ext-privacy-pill"]');
    expect(privacyPill).not.toBeNull();
    expect(privacyPill?.textContent).toContain('Device Only');
    expect(privacyPill?.getAttribute('aria-pressed')).toBe('true');

    await vi.waitFor(() => {
      expect(container.querySelector('#workspace-main')).not.toBeNull();
      expect(container.textContent).toContain('Local storage ready.');
    });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('automatically consumes pre-staged save-note clips on mount and reacts to CLIP_STAGED bus events for ask-chat and table-csv', async () => {
    await enqueueClip({
      id: 'pre-staged-note-1',
      kind: 'article-markdown',
      intent: 'save-note',
      sourceTitle: 'Zero Trust Extension Architecture',
      sourceUrl: 'https://docs.example.com/security/mv3?token=strip_secret',
      capturedAtMs: Date.UTC(2026, 10, 30, 6, 40, 0),
      content: 'All extension views start strictly in Device Only mode.',
    });

    await act(async () => {
      root?.render(<SidePanelApp />);
    });

    const statusBar = container.querySelector('[data-testid="ext-surface-status"]');
    expect(statusBar?.getAttribute('aria-live')).toBe('polite');

    // Wait for pre-staged save-note clip to be consumed and persisted into NORMAL storage
    await vi.waitFor(async () => {
      expect(await peekPendingClips()).toHaveLength(0);
      expect(statusBar?.textContent).toContain('Zero Trust Extension Architecture');
    });

    const db = new KnowledgeDb();
    await db.open();
    try {
      const normalRows = await db.normalRecords.toArray();
      const savedNote = normalRows.find(
        row => row.value.payload.title === 'Zero Trust Extension Architecture',
      );
      expect(savedNote).toBeDefined();
      expect(savedNote?.value.metadata.policy.storage).toBe('NORMAL');
      expect(await db.vaultEnvelopes.count()).toBe(0);
    } finally {
      db.close();
    }

    // Stage a workspace-targeted clip and verify SidePanelApp skips stealing it; then stage ask-chat and table-csv
    const busSender = new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME);
    try {
      await enqueueClip({
        id: 'live-workspace-csv-skip',
        kind: 'table-csv',
        intent: 'analyze-csv',
        sourceTitle: 'Studio Only Table',
        sourceUrl: 'https://billing.example.com/studio',
        capturedAtMs: Date.UTC(2026, 10, 30, 6, 44, 0),
        content: 'col1,col2\n1,2',
        rowCount: 1,
        columnCount: 2,
      });
      await act(async () => {
        busSender.postMessage({
          schemaVersion: 1,
          type: 'CLIP_STAGED',
          clipId: 'live-workspace-csv-skip',
          kind: 'table-csv',
          intent: 'analyze-csv',
          targetSurface: 'workspace',
          sourceSurface: 'background',
        });
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(container.querySelector('[data-testid="ext-clip-handoff-banner"]')).toBeNull();
      await clearAllStagedClips();

      await enqueueClip({
        id: 'live-chat-clip-2',
        kind: 'selection',
        intent: 'ask-chat',
        sourceTitle: 'CSP Wasm Policy Notes',
        sourceUrl: 'https://developer.example.com/mv3/csp',
        capturedAtMs: Date.UTC(2026, 10, 30, 6, 45, 0),
        content: 'Use wasm-unsafe-eval without unsafe-inline.',
      });

      await act(async () => {
        busSender.postMessage({
          schemaVersion: 1,
          type: 'CLIP_STAGED',
          clipId: 'live-chat-clip-2',
          kind: 'selection',
          intent: 'ask-chat',
          sourceSurface: 'background',
        });
      });

      await vi.waitFor(() => {
        const handoffBanner = container.querySelector('[data-testid="ext-clip-handoff-banner"]');
        expect(handoffBanner).not.toBeNull();
        expect(handoffBanner?.textContent).toContain('CSP Wasm Policy Notes');
        expect(statusBar?.textContent).toContain('CSP Wasm Policy Notes');
      });

      const startChatBtn = container.querySelector(
        '[data-testid="ext-handoff-start-chat-btn"]',
      ) as HTMLButtonElement | null;
      expect(startChatBtn).not.toBeNull();

      await act(async () => {
        startChatBtn?.click();
      });

      await vi.waitFor(() => {
        expect(statusBar?.textContent).toContain('chat');
      });

      // Stage a table-csv clip and broadcast CLIP_STAGED
      await enqueueClip({
        id: 'live-csv-clip-3',
        kind: 'table-csv',
        intent: 'analyze-csv',
        sourceTitle: 'Cloud Cost Breakdown',
        sourceUrl: 'https://billing.example.com/q4',
        capturedAtMs: Date.UTC(2026, 10, 30, 6, 50, 0),
        content: 'service,monthly_usd\nCompute,120.50\nStorage,42.25',
        rowCount: 2,
        columnCount: 2,
      });

      await act(async () => {
        busSender.postMessage({
          schemaVersion: 1,
          type: 'CLIP_STAGED',
          clipId: 'live-csv-clip-3',
          kind: 'table-csv',
          intent: 'analyze-csv',
          sourceSurface: 'popup',
        });
      });

      await vi.waitFor(() => {
        const handoffBanner = container.querySelector('[data-testid="ext-clip-handoff-banner"]');
        expect(handoffBanner?.textContent).toContain('Cloud Cost Breakdown');
        expect(
          container.querySelector('[data-testid="ext-handoff-load-csv-btn"]'),
        ).not.toBeNull();
        expect(
          container.querySelector('[data-testid="ext-handoff-open-studio-btn"]'),
        ).not.toBeNull();
      });
    } finally {
      busSender.close();
    }
  });

  it('dispatches CLIP_ACTIVE_TAB on Clip Page / Clip Table and launches workspace.html on Open Studio', async () => {
    const sendMessage = vi.fn(async (msg: unknown) => {
      const typed = msg as { type?: string };
      if (typed.type === 'CLIP_ACTIVE_TAB') {
        return { ok: true };
      }
      return undefined;
    });
    const tabsCreate = vi.fn(async () => ({ id: 99 }));
    const getURL = vi.fn((path: string) => `chrome-extension://abcdefghijklmnopabcdefghijklmnop/${path}`);

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: 'abcdefghijklmnopabcdefghijklmnop',
        getURL,
        sendMessage,
      },
      tabs: {
        create: tabsCreate,
      },
    };

    await act(async () => {
      root?.render(<SidePanelApp />);
    });

    await vi.waitFor(() => {
      expect(container.querySelector('#workspace-main')).not.toBeNull();
    });

    const clipPageBtn = container.querySelector(
      '[data-testid="ext-clip-page-btn"]',
    ) as HTMLButtonElement | null;
    const clipTableBtn = container.querySelector(
      '[data-testid="ext-clip-table-btn"]',
    ) as HTMLButtonElement | null;
    const openStudioBtn = container.querySelector(
      '[data-testid="ext-open-studio-btn"]',
    ) as HTMLButtonElement | null;
    const statusBar = container.querySelector('[data-testid="ext-surface-status"]');

    await act(async () => {
      clipPageBtn?.click();
    });

    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          schemaVersion: 1,
          type: 'CLIP_ACTIVE_TAB',
          kind: 'article-markdown',
        }),
      );
      expect(statusBar?.textContent?.length).toBeGreaterThan(0);
    });

    await act(async () => {
      clipTableBtn?.click();
    });

    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          schemaVersion: 1,
          type: 'CLIP_ACTIVE_TAB',
          kind: 'table-csv',
          intent: 'analyze-csv',
        }),
      );
    });

    await act(async () => {
      openStudioBtn?.click();
    });

    await vi.waitFor(() => {
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          schemaVersion: 1,
          type: 'OPEN_STUDIO_TAB',
        }),
      );
      expect(tabsCreate).toHaveBeenCalledWith({
        url: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/workspace.html',
      });
    });
  });

  it(
    'immediately tears down unlocked Vault DOM when VAULT_STATE_CHANGED lock broadcast arrives from another extension surface',
    async () => {
      const popupCoordinator = createCrossViewCoordinator({ surface: 'popup' });

      try {
        await act(async () => {
          root?.render(<SidePanelApp />);
        });

        await vi.waitFor(() => {
          expect(container.textContent).toContain('Local storage ready.');
        });

        // Navigate to the Vault section in WorkspaceFrame
        const vaultNavBtn = container.querySelector(
          'button[aria-label^="Vault"]',
        ) as HTMLButtonElement | null;
        expect(vaultNavBtn).not.toBeNull();

        await act(async () => {
          vaultNavBtn?.click();
        });

        await vi.waitFor(() => {
          expect(container.textContent).toContain('Create a password-protected Vault');
        });

        // Configure and unlock Vault with a strong passphrase
        const passphrase = 'Correct-Horse-Battery-99!';
        const pwInput = findInputByLabel(container, 'Password');
        const confirmInput = findInputByLabel(container, 'Confirm password');

        await act(async () => {
          setInputValue(pwInput, passphrase);
          setInputValue(confirmInput, passphrase);
        });

        const createVaultBtn = Array.from(container.querySelectorAll('button')).find(
          btn => btn.textContent?.trim() === 'Create Vault',
        ) as HTMLButtonElement | undefined;
        expect(createVaultBtn).toBeDefined();

        await act(async () => {
          createVaultBtn?.click();
        });

        await vi.waitFor(
          () => {
            expect(container.textContent).toContain('Vault unlocked');
            expect(container.querySelector('[data-testid="ext-lock-vault-btn"]')).not.toBeNull();
          },
          { timeout: 10_000 },
        );

        // Save a protected record in the unlocked Vault
        const secretTitle = 'PROTECTED_VAULT_PASSPORT_TITLE_8842';
        const secretBody = 'PROTECTED_VAULT_SECRET_PAYLOAD_9911';
        const titleInput = findInputByLabel(container, 'Title');
        const contentArea = findTextareaByLabel(container, 'Content');

        await act(async () => {
          setInputValue(titleInput, secretTitle);
          setInputValue(contentArea, secretBody);
        });

        const saveVaultBtn = Array.from(container.querySelectorAll('button')).find(
          btn => btn.textContent?.trim() === 'Save encrypted record',
        ) as HTMLButtonElement | undefined;
        expect(saveVaultBtn).toBeDefined();

        await act(async () => {
          saveVaultBtn?.click();
        });

        await vi.waitFor(() => {
          expect(document.body.innerHTML).toContain(secretTitle);
        });

        // Stage a handoff banner before lock to verify Vault lock wipes staged banner DOM too
        await enqueueClip({
          id: 'pre-lock-handoff-banner',
          kind: 'selection',
          intent: 'ask-chat',
          sourceTitle: 'SENSITIVE_CLIP_BANNER_TITLE',
          sourceUrl: 'https://docs.example.com/private',
          capturedAtMs: Date.UTC(2026, 10, 30, 6, 55, 0),
          content: 'SENSITIVE_CLIP_BANNER_BODY',
        });
        const busSender = new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME);
        await act(async () => {
          busSender.postMessage({
            schemaVersion: 1,
            type: 'CLIP_STAGED',
            clipId: 'pre-lock-handoff-banner',
            kind: 'selection',
            intent: 'ask-chat',
            sourceSurface: 'popup',
          });
        });
        await vi.waitFor(() => {
          expect(container.querySelector('[data-testid="ext-clip-handoff-banner"]')).not.toBeNull();
        });
        busSender.close();

        // Now trigger cross-surface Vault lock from Popup!
        await act(async () => {
          popupCoordinator.broadcastVaultLock();
        });

        await vi.waitFor(() => {
          expect(document.body.innerHTML).not.toContain(secretTitle);
          expect(document.body.innerHTML).not.toContain(secretBody);
          expect(document.body.innerHTML).not.toContain('SENSITIVE_CLIP_BANNER_TITLE');
          expect(container.querySelector('[data-testid="ext-clip-handoff-banner"]')).toBeNull();
          expect(container.querySelector('[data-testid="ext-lock-vault-btn"]')).toBeNull();
        });

        expect(document.body.innerHTML).not.toContain(secretTitle);
        expect(document.body.innerHTML).not.toContain(secretBody);
      } finally {
        popupCoordinator.dispose();
      }
    },
    15_000,
  );

  it('mounts cleanly via mountSidePanelRoot in StrictMode and handles EC01 VAULT_STATE_CHANGED bus events', async () => {
    const mountTarget = document.createElement('div');
    document.body.appendChild(mountTarget);
    let mountedRoot: Root | null = null;
    const busSender = new BroadcastChannel(EXTENSION_BUS_CHANNEL_NAME);

    try {
      await act(async () => {
        mountedRoot = mountSidePanelRoot(mountTarget);
      });
      expect(mountedRoot).not.toBeNull();
      expect(mountTarget.querySelector('[data-ext-surface="sidepanel"]')).not.toBeNull();

      await act(async () => {
        busSender.postMessage({
          schemaVersion: 1,
          type: 'VAULT_STATE_CHANGED',
          locked: true,
          lockEpoch: 4,
          sourceSurface: 'background',
        });
      });

      await vi.waitFor(() => {
        const statusBar = mountTarget.querySelector('[data-testid="ext-surface-status"]');
        expect(statusBar?.textContent).toContain('Vault locked');
      });
    } finally {
      busSender.close();
      if (mountedRoot) {
        act(() => {
          (mountedRoot as Root).unmount();
        });
      }
      mountTarget.remove();
    }
  });
});
