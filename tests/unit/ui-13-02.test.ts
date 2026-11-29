// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StorageDashboard } from '../../src/components/StorageDashboard';
import { WorkspaceStorage } from '../../src/components/WorkspaceStorage';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let originalStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      estimate: vi.fn(async () => ({
        usage: 50 * 1024 * 1024,
        quota: 200 * 1024 * 1024,
      })),
      persisted: vi.fn(async () => false),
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

describe('UI-13.02 storage and maintenance dashboard', () => {
  it('renders Unavailable rather than 0 MiB when usage or quota is null and renders tabular MiB with progress bar when finite', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(StorageDashboard, {
            usage: null,
            quota: null,
            persisted: false,
            recoveryEnabled: false,
            onRequestPersistence: async () => {},
            onRestore: async () => {},
          }),
        );
      });

      expect(host.textContent).toContain('Unavailable');
      expect(host.textContent).not.toContain('0 MiB');
      expect(host.textContent).toContain('Storage may be evicted');
      expect(host.querySelector('progress')).toBeNull();

      const onRecoverCleanup = vi.fn(async () => {});
      const onRepairIndex = vi.fn(async () => {});
      await act(async () => {
        root.render(
          createElement(StorageDashboard, {
            usage: 50 * 1024 * 1024,
            quota: 200 * 1024 * 1024,
            persisted: true,
            recoveryEnabled: true,
            onRecoverCleanup,
            onRepairIndex,
            maintenanceStatus: 'Local index recovery completed.',
            onRequestPersistence: async () => {},
            onBackup: async () => {},
            onRestore: async () => {},
          }),
        );
      });

      expect(host.textContent).toContain('50 MiB');
      expect(host.textContent).toContain('200 MiB');
      expect(host.textContent).toContain('Persistent storage granted');
      const progress = host.querySelector('progress') as HTMLProgressElement;
      expect(progress).not.toBeNull();
      expect(progress.value).toBeCloseTo(0.25, 2);
      expect(host.textContent).toContain('Local index recovery completed.');

      const cleanupBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Resume local cleanup'),
      )!;
      const repairBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Repair local index'),
      )!;
      expect(cleanupBtn).toBeDefined();
      expect(repairBtn).toBeDefined();
      await act(async () => {
        cleanupBtn.click();
        repairBtn.click();
      });
      expect(onRecoverCleanup).toHaveBeenCalledTimes(1);
      expect(onRepairIndex).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('disables Normal removal while onlineAllowed is true and confirms via UiDialog with exact count and Vault/remote/backup warning', async () => {
    const onChanged = vi.fn(async () => {});
    const removeListedNormal = vi.fn(async (approve: (count: number) => Promise<boolean>) => {
      const ok = await approve(3);
      return ok ? { removed: 3, pending: 0, failed: 0 } : { removed: 0, pending: 0, failed: 0 };
    });

    const onlineWorkspace = {
      recoveryEnabled: true,
      onlineAllowed: true,
      removeListedNormal,
      storageActivity: vi.fn(async () => []),
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(WorkspaceStorage, { workspace: onlineWorkspace, onChanged }));
        await Promise.resolve();
      });

      const disabledRemoveBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Remove listed local Normal records'),
      ) as HTMLButtonElement;
      expect(disabledRemoveBtn.disabled).toBe(true);

      const offlineWorkspace = {
        recoveryEnabled: true,
        onlineAllowed: false,
        removeListedNormal,
        storageActivity: vi.fn(async () => []),
      } as unknown as LocalWorkspace;

      await act(async () => {
        root.render(createElement(WorkspaceStorage, { workspace: offlineWorkspace, onChanged }));
        await Promise.resolve();
      });

      const removeBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Remove listed local Normal records'),
      ) as HTMLButtonElement;
      expect(removeBtn.disabled).toBe(false);

      await act(async () => {
        removeBtn.click();
        await Promise.resolve();
      });

      const dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain('3');
      expect(dialog?.textContent).toMatch(/Vault/i);
      expect(dialog?.textContent).toMatch(/remote/i);
      expect(dialog?.textContent).toMatch(/\.vlbak|earlier backups/i);

      const confirmBtn = Array.from(dialog!.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Remove 3'),
      ) as HTMLButtonElement;
      await act(async () => {
        confirmBtn.click();
        await Promise.resolve();
      });

      expect(removeListedNormal).toHaveBeenCalledTimes(1);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
