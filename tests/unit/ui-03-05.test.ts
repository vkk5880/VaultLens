// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeChatRecord(id: string, title: string): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind: 'chat',
      revision: 1,
      policy: {
        storage: 'NORMAL',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
      origin: 'captured',
      state: 'active',
      createdAt: '2026-11-29T09:00:00.000Z',
      updatedAt: '2026-11-29T09:30:00.000Z',
      lineage: [],
    },
    payload: {
      title,
      tags: [],
      capturedAt: '2026-11-29T09:00:00.000Z',
      mime: null,
      hash: null,
      fields: { text: '', turns: [] },
    },
  } as NormalRecord;
}

function createVaultHarness() {
  const listeners = new Set<() => void>();
  let snap = {
    configured: true,
    unlocked: true,
    pending: false,
    generation: 1,
  };
  const vault = {
    subscribe: vi.fn((listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }),
    snapshot: vi.fn(() => snap),
    unlock: vi.fn(async () => {}),
    lock: vi.fn(async () => {
      snap = { ...snap, unlocked: false, generation: snap.generation + 1 };
      for (const listener of listeners) listener();
    }),
    list: vi.fn(async () => [
      {
        id: '99999999-9999-4999-8999-999999999999',
        title: 'Vault Top Secret Key',
        kind: 'secret',
        revision: 1,
      },
    ]),
  };
  return {
    vault,
    emitLock: () => {
      snap = { ...snap, unlocked: false, generation: snap.generation + 1 };
      for (const listener of listeners) listener();
    },
    emitUnlock: () => {
      snap = { ...snap, unlocked: true, generation: snap.generation + 1 };
      for (const listener of listeners) listener();
    },
  };
}

function createFakeWorkspace(
  vault: ReturnType<typeof createVaultHarness>['vault'],
  overrides: Partial<Record<string, unknown>> = {},
): LocalWorkspace {
  const base = {
    strictState: 'STRICT_READY',
    aiState: 'unavailable',
    aiAvailable: false,
    deviceReadiness: 'unsupported',
    cloudAIAvailable: false,
    chatAIIdle: true,
    modelDownloadAvailable: false,
    vaultMovesEnabled: false,
    syncEnabled: false,
    syncSelected: false,
    syncTiers: { normal: false, vault: false },
    configRefreshAvailable: false,
    attachmentAvailable: () => false,
    attachmentPlannerAvailable: false,
    list: vi.fn(async () => ({ records: [], partial: false })),
    read: vi.fn(async () => null),
    search: vi.fn(async () => ({
      status: 'no-match',
      results: [],
      policyEpoch: 1,
      snippetsTruncated: false,
      nextCursor: null,
      conflictingFacts: [],
      engine: 'minisearch',
    })),
    recoverStartup: vi.fn(async () => ({
      cleanupPending: false,
      blobPending: false,
      indexPartial: false,
    })),
    recordPrivacyStatus: vi.fn(async () => ({
      locked: false,
      pending: false,
      remoteCleanupPending: false,
    })),
    routingStatus: vi.fn(async () => ({
      source: 'default',
      cloud: false,
      fetchedAt: null,
      config: { emergency_local_only: false },
    })),
    privacyActivity: vi.fn(async () => []),
    executionTrace: vi.fn(async () => null),
    loadDraft: vi.fn(async () => ''),
    listCloudDrafts: vi.fn(async () => []),
    syncSubscribe: vi.fn(() => () => {}),
    storageActivity: vi.fn(async () => ({ pendingWrites: 0, pendingBlobs: 0, pendingDeletes: 0 })),
    openVault: vi.fn(async () => vault),
    close: vi.fn(),
    cancelAI: vi.fn(),
    cancelCloudAI: vi.fn(async () => {}),
    ...overrides,
  };
  return base as unknown as LocalWorkspace;
}

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-03.05 cross-view lifecycle and guarded navigation', () => {
  beforeEach(() => {
    window.localStorage.setItem(
      'vaultlens:setup-preferences:v1',
      JSON.stringify({ completed: true, dismissed: false }),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    document.body.replaceChildren();
  });

  it('observes Vault lock state at LocalKnowledge root even while viewing Chats/Knowledge and removes all protected Vault DOM when locked or switched away', async () => {
    const harness = createVaultHarness();
    const fakeWorkspace = createFakeWorkspace(harness.vault);
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      // Root subscribed to Vault immediately while on default Chats view
      expect(fakeWorkspace.openVault).toHaveBeenCalledTimes(1);
      expect(harness.vault.subscribe).toHaveBeenCalled();

      const navButtons = () =>
        Array.from(
          view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
        ) as HTMLButtonElement[];

      // Vault is initially unlocked; switching to Vault mounts VaultRecords
      const vaultBtn = navButtons().find(b => b.textContent?.includes('Vault'))!;
      await act(async () => {
        vaultBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(view.host.textContent).toContain('Vault Top Secret Key');

      // Switching away to Knowledge completely unmounts VaultRecords (zero protected DOM, no display:none)
      const knowledgeBtn = navButtons().find(b => b.textContent?.includes('Knowledge'))!;
      await act(async () => {
        knowledgeBtn.click();
        await Promise.resolve();
      });
      expect(view.host.textContent).not.toContain('Vault Top Secret Key');
      expect(view.host.textContent).not.toContain('secret-value-xyz');
      expect(view.host.querySelector('[aria-label="Vault"]')).toBeNull();

      // Locking Vault while viewing Knowledge updates vaultLockEpoch & Vault status immediately
      const epochBefore = view.host
        .querySelector('[data-vault-lock-epoch]')
        ?.getAttribute('data-vault-lock-epoch');
      act(() => {
        harness.emitLock();
      });
      const epochAfter = view.host
        .querySelector('[data-vault-lock-epoch]')
        ?.getAttribute('data-vault-lock-epoch');
      expect(Number(epochAfter)).toBeGreaterThan(Number(epochBefore));

      // Navigating back to Vault while locked shows sealed gate with zero protected DOM
      await act(async () => {
        vaultBtn.click();
        await Promise.resolve();
      });
      expect(view.host.textContent).toContain('Vault locked.');
      expect(view.host.textContent).not.toContain('Vault Top Secret Key');
    } finally {
      view.unmount();
    }
  });

  it('guards section navigation during active inference/cloud review, allowing Stay here or explicit cancellation via cancelAI/cancelCloudAI before unmounting', async () => {
    const harness = createVaultHarness();
    const chat = makeChatRecord('11111111-1111-4111-8111-111111111111', 'Active Stream Chat');
    let idle = true;
    const cancelAI = vi.fn(() => {
      idle = true;
    });
    const cancelCloudAI = vi.fn(async () => {
      idle = true;
    });

    const fakeWorkspace = createFakeWorkspace(harness.vault, {
      list: vi.fn(async () => ({ records: [chat], partial: false })),
      cancelAI,
      cancelCloudAI,
    });
    Object.defineProperty(fakeWorkspace, 'chatAIIdle', {
      configurable: true,
      get: () => idle,
    });
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // Open the chat
      const chatBtn = Array.from(
        view.host.querySelectorAll('[aria-label="Chat history"] button'),
      ).find(b => b.textContent?.includes('Active Stream Chat')) as HTMLButtonElement;
      await act(async () => {
        chatBtn.click();
      });
      expect(view.host.querySelector('[aria-label="Local chat history"]')).not.toBeNull();

      // Simulate active inference / cloud review in progress
      idle = false;

      // Attempt to switch to Knowledge while chatAIIdle === false
      const knowledgeBtn = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.includes('Knowledge')) as HTMLButtonElement;
      act(() => {
        knowledgeBtn.click();
      });

      // Confirmation dialog opens; view stays on Chats and cancelAI not yet called
      let dialog = document.body.querySelector('[role="dialog"]')!;
      expect(dialog).not.toBeNull();
      expect(cancelAI).not.toHaveBeenCalled();
      expect(view.host.querySelector('[aria-label="Local chat history"]')).not.toBeNull();

      // Click "Stay here" -> aborts navigation without cancelling operation
      const stayBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Stay here',
      ) as HTMLButtonElement;
      act(() => {
        stayBtn.click();
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(cancelAI).not.toHaveBeenCalled();
      expect(view.host.querySelector('[aria-label="Local chat history"]')).not.toBeNull();

      // Try switching again and confirm cancellation
      act(() => {
        knowledgeBtn.click();
      });
      dialog = document.body.querySelector('[role="dialog"]')!;
      const confirmBtn = Array.from(dialog.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Cancel operation and switch'),
      ) as HTMLButtonElement;
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });

      expect(cancelAI).toHaveBeenCalledTimes(1);
      expect(cancelCloudAI).toHaveBeenCalledTimes(1);
      expect(view.host.querySelector('[aria-label="Local chat history"]')).toBeNull();
      expect(view.host.querySelector('form[aria-label="Capture knowledge"]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('allows immediate section navigation to Settings while initial root openVault() is still settling', async () => {
    const harness = createVaultHarness();
    let vaultBootPending = true;
    let resolveVault!: (value: typeof harness.vault) => void;
    const openVaultPromise = new Promise<typeof harness.vault>(resolve => {
      resolveVault = resolve;
    });

    const fakeWorkspace = createFakeWorkspace(harness.vault, {
      openVault: vi.fn(() => openVaultPromise),
    });
    Object.defineProperty(fakeWorkspace, 'chatAIIdle', {
      configurable: true,
      get: () => !vaultBootPending,
    });
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));

    try {
      await act(async () => {
        await Promise.resolve();
      });

      // Click Settings while initial root openVault() is still pending
      const settingsBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Settings',
      ) as HTMLButtonElement;
      act(() => {
        settingsBtn.click();
      });

      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(
        view.host.querySelector('[aria-label="Privacy and appearance settings"]'),
      ).not.toBeNull();

      // Finish initial openVault() boot
      await act(async () => {
        vaultBootPending = false;
        resolveVault(harness.vault);
        await openVaultPromise;
      });
    } finally {
      view.unmount();
    }
  });
});
