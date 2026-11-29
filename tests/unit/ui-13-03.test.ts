// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import { Settings } from '../../src/components/Settings';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let originalStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      estimate: vi.fn(async () => ({ usage: 2048, quota: 1048576 })),
      persisted: vi.fn(async () => true),
      persist: vi.fn(async () => true),
    },
  });
});

afterEach(() => {
  document.body.replaceChildren();
  if (originalStorageDescriptor) {
    Object.defineProperty(navigator, 'storage', originalStorageDescriptor);
  } else {
    delete (navigator as { storage?: unknown }).storage;
  }
  vi.restoreAllMocks();
});

function createMaintenanceWorkspace(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    strictState: 'STRICT_READY',
    aiState: 'unavailable',
    deviceReadiness: 'unsupported',
    configRefreshAvailable: false,
    recoveryEnabled: false,
    onlineAllowed: false,
    syncSelected: false,
    syncTiers: { normal: false, vault: false },
    chatAIIdle: true,
    vaultMovesEnabled: false,
    list: vi.fn(async () => ({ records: [], partial: false })),
    openVault: vi.fn(async () => ({
      subscribe: () => () => {},
      snapshot: () => ({ configured: false, unlocked: false, pending: false, generation: 0 }),
      lock: vi.fn(),
    })),
    recoverStartup: vi.fn(async () => ({
      cleanupPending: 1,
      blobPending: 0,
      indexPartial: false,
    })),
    recoverCleanup: vi.fn(async () => ({ pending: 0 })),
    repairIndex: vi.fn(async () => ({ partial: false })),
    routingStatus: vi.fn(async () => ({
      source: 'defaults',
      cloud: false,
      search: false,
      urlContext: false,
      live: false,
      sync: false,
      fetchedAt: null,
      version: 0,
      config: { emergency_local_only: false },
    })),
    storageActivity: vi.fn(async () => []),
    privacyActivity: vi.fn(async () => []),
    syncSubscribe: vi.fn(() => () => {}),
    attachmentAvailable: vi.fn(() => false),
    close: vi.fn(),
    ...overrides,
  } as unknown as LocalWorkspace;
}

describe('UI-13.03 maintenance action relocation', () => {
  it('removes standalone maintenance buttons from Knowledge and surfaces only a quiet recovery banner when pending', async () => {
    const workspace = createMaintenanceWorkspace();
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(workspace);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(LocalKnowledge));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      const knowledgeBtn = Array.from(host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Knowledge',
      )!;
      await act(async () => {
        knowledgeBtn.click();
        await Promise.resolve();
      });

      expect(host.textContent).not.toContain('Resume local cleanup');
      expect(host.textContent).not.toContain('Repair local index');
      expect(host.textContent).toContain('Open Storage & maintenance');

      const openStorageBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Open Storage & maintenance'),
      )!;
      await act(async () => {
        openStorageBtn.click();
        await Promise.resolve();
      });

      expect(host.querySelector('[aria-label="Privacy and appearance settings"]')).not.toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('executes Resume local cleanup and Repair local index inside Settings -> Storage & maintenance with single-flight protection, refresh sync, and warning states', async () => {
    let resolveCleanup!: (v: { pending: number }) => void;
    const recoverCleanup = vi.fn(
      () =>
        new Promise<{ pending: number }>(resolve => {
          resolveCleanup = resolve;
        }),
    );
    const repairIndex = vi.fn(async () => ({ partial: true }));
    const onChanged = vi.fn(async () => {});
    const workspace = createMaintenanceWorkspace({ recoverCleanup, repairIndex });

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(Settings, { workspace, onChanged }));
        await Promise.resolve();
      });

      const storageTab = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
        t => t.textContent?.trim() === 'Storage & maintenance',
      )!;
      await act(async () => {
        storageTab.click();
        await Promise.resolve();
      });

      const maintenanceSection = host.querySelector('[aria-label="Local maintenance"]')!;
      const dangerSection = host.querySelector('[aria-label="Danger zone"]')!;
      expect(maintenanceSection).not.toBeNull();
      expect(dangerSection).not.toBeNull();
      expect(maintenanceSection.contains(dangerSection)).toBe(false);

      const cleanupBtn = Array.from(maintenanceSection.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Resume local cleanup'),
      ) as HTMLButtonElement;
      const repairBtn = Array.from(maintenanceSection.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Repair local index'),
      ) as HTMLButtonElement;

      // Double-click while in flight only invokes recoverCleanup once
      await act(async () => {
        cleanupBtn.click();
        cleanupBtn.click();
      });
      expect(recoverCleanup).toHaveBeenCalledTimes(1);
      expect(cleanupBtn.disabled).toBe(true);
      expect(repairBtn.disabled).toBe(true);

      await act(async () => {
        resolveCleanup({ pending: 2 });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(maintenanceSection.textContent).toContain('Local cleanup still pending (2).');

      // Second cleanup resolves cleanly
      recoverCleanup.mockResolvedValueOnce({ pending: 0 });
      await act(async () => {
        cleanupBtn.click();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(onChanged).toHaveBeenCalledTimes(2);
      expect(maintenanceSection.textContent).toContain('Local cleanup recovered.');

      // Partial index recovery reports warning status
      await act(async () => {
        repairBtn.click();
        await Promise.resolve();
      });
      expect(repairIndex).toHaveBeenCalledTimes(1);
      expect(maintenanceSection.textContent).toContain(
        'Index recovery incomplete; some results may be missing.',
      );

      // Complete index recovery reports clean completion
      repairIndex.mockResolvedValueOnce({ partial: false });
      await act(async () => {
        repairBtn.click();
        await Promise.resolve();
      });
      expect(maintenanceSection.textContent).toContain('Local index recovery completed.');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
