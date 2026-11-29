// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupPanel } from '../../src/components/BackupPanel';
import { WorkspaceStorage } from '../../src/components/WorkspaceStorage';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let originalStorageDescriptor: PropertyDescriptor | undefined;

beforeEach(() => {
  originalStorageDescriptor = Object.getOwnPropertyDescriptor(navigator, 'storage');
  Object.defineProperty(navigator, 'storage', {
    configurable: true,
    value: {
      estimate: vi.fn(async () => ({ usage: 4096, quota: 1048576 })),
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

function setControlledValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('UI-13.04 encrypted backup and restore', () => {
  it('keeps backup and restore disabled with policy explanation when recoveryEnabled is false', async () => {
    const workspace = {
      recoveryEnabled: false,
      onlineAllowed: false,
      storageActivity: vi.fn(async () => []),
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(
          createElement(WorkspaceStorage, {
            workspace,
            onChanged: vi.fn(async () => {}),
          }),
        );
        await Promise.resolve();
      });

      const exportBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Export encrypted backup'),
      ) as HTMLButtonElement;
      const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
      expect(exportBtn.disabled).toBe(true);
      expect(fileInput.disabled).toBe(true);
      expect(host.textContent).toContain(
        'Portable recovery is disabled until its policy and restore checks pass.',
      );
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('gates VAULT secret items behind separate secret authorization and calls endBackupSession on close', async () => {
    const beginBackupSession = vi.fn(async () => {});
    const endBackupSession = vi.fn(async () => {});
    const exportBackup = vi.fn(async () => {});
    const backupCandidates = vi.fn(async () => [
      { id: 'rec-note', revision: 2, kind: 'note', title: 'Vault Note' },
      { id: 'rec-secret', revision: 1, kind: 'secret', title: 'API Key Secret' },
    ]);
    const onClose = vi.fn();

    const workspace = {
      syncSubscribe: vi.fn(() => () => {}),
      openVault: vi.fn(async () => ({
        subscribe: () => () => {},
      })),
      beginBackupSession,
      endBackupSession,
      backupCandidates,
      exportBackup,
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(BackupPanel, { workspace, onClose }));
        await Promise.resolve();
      });

      // Step 1: Authorize backup session via UiDialog
      const startBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Start backup session'),
      ) as HTMLButtonElement;
      await act(async () => {
        startBtn.click();
        await Promise.resolve();
      });
      const authDialog = document.body.querySelector('[role="dialog"]')!;
      expect(authDialog).not.toBeNull();
      const confirmAuthBtn = Array.from(authDialog.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Pause Device Only'),
      ) as HTMLButtonElement;
      await act(async () => {
        confirmAuthBtn.click();
        await Promise.resolve();
      });
      expect(beginBackupSession).toHaveBeenCalledWith(true);

      // Step 2: Switch to VAULT and load eligible candidates
      const tierSelect = host.querySelector('select') as HTMLSelectElement;
      await act(async () => {
        setControlledValue(tierSelect, 'VAULT');
        await Promise.resolve();
      });

      const loadBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Load eligible selection'),
      ) as HTMLButtonElement;
      await act(async () => {
        loadBtn.click();
        await Promise.resolve();
      });

      const checkboxes = Array.from(
        host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      const noteCheckbox = checkboxes.find(c =>
        c.closest('label')?.textContent?.includes('Vault Note'),
      )!;
      const secretCheckbox = checkboxes.find(c =>
        c.closest('label')?.textContent?.includes('API Key Secret'),
      )!;
      const authorizeSecretCheckbox = checkboxes.find(c =>
        c.closest('label')?.textContent?.includes('Separately authorize encrypted secret backup'),
      )!;

      expect(noteCheckbox.disabled).toBe(false);
      expect(secretCheckbox.disabled).toBe(true);

      // Select all eligible should select note only while secret gate is unchecked
      const selectAllBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Select all eligible'),
      ) as HTMLButtonElement;
      await act(async () => {
        selectAllBtn.click();
      });
      expect(noteCheckbox.checked).toBe(true);
      expect(secretCheckbox.checked).toBe(false);

      // Check secret authorization gate -> secret becomes enabled
      await act(async () => {
        authorizeSecretCheckbox.click();
      });
      expect(secretCheckbox.disabled).toBe(false);

      // Close and return to Device Only
      const closeBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Close and return to Device Only'),
      ) as HTMLButtonElement;
      await act(async () => {
        closeBtn.click();
        await Promise.resolve();
      });
      expect(endBackupSession).toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('clears restore password inputs on wrong password or Cancel without mutating records', async () => {
    const onChanged = vi.fn(async () => {});
    const restoreBackup = vi.fn(async () => {
      throw new Error('INVALID_PASSWORD');
    });
    const workspace = {
      recoveryEnabled: true,
      onlineAllowed: false,
      restoreBackup,
      storageActivity: vi.fn(async () => []),
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(WorkspaceStorage, { workspace, onChanged }));
        await Promise.resolve();
      });

      const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
      const mockFile = new File(['encrypted-bytes'], 'vault-backup.vlbak', {
        type: 'application/octet-stream',
      });
      Object.defineProperty(fileInput, 'files', {
        configurable: true,
        value: [mockFile],
      });

      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await Promise.resolve();
      });

      expect(host.textContent).toContain('vault-backup.vlbak');
      expect(host.textContent).toContain('Existing records will not be overwritten');

      const passwordInputs = Array.from(
        host.querySelectorAll<HTMLInputElement>('input[type="password"]'),
      );
      expect(passwordInputs).toHaveLength(2);
      await act(async () => {
        setControlledValue(passwordInputs[0]!, 'wrong-pass');
        setControlledValue(passwordInputs[1]!, 'vault-pass');
      });
      expect(passwordInputs[0]!.value).toBe('wrong-pass');

      const form = host.querySelector('form')!;
      await act(async () => {
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(restoreBackup).toHaveBeenCalledTimes(1);
      expect(onChanged).not.toHaveBeenCalled();
      expect(passwordInputs[0]!.value).toBe('');
      expect(passwordInputs[1]!.value).toBe('');
      expect(host.textContent).toContain('Restore refused');

      // Cancel clears credentials and unmounts restore form
      await act(async () => {
        setControlledValue(passwordInputs[0]!, 'temp-pass');
      });
      const cancelBtn = Array.from(form.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;
      await act(async () => {
        cancelBtn.click();
      });
      expect(host.querySelector('form')).toBeNull();
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });
});
