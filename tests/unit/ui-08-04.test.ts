// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VaultRecord } from '../../src/core/crypto/vault-repository';
import type { VaultView, VaultWorkspace } from '../../src/core/knowledge/vault-workspace';
import { VaultRecords } from '../../src/components/VaultRecords';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(node);
  });
  return {
    host,
    rerender: (next: ReturnType<typeof createElement>) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

function setNativeInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    'value',
  )?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function findInputByLabel(container: ParentNode, labelText: string): HTMLInputElement {
  const labels = Array.from(container.querySelectorAll('label'));
  const label = labels.find(l => l.textContent?.trim() === labelText);
  if (label) {
    const htmlFor = label.getAttribute('for');
    if (htmlFor) {
      const byId = Array.from(container.querySelectorAll('input')).find(
        el => el.id === htmlFor,
      );
      if (byId) return byId;
    }
    const nested = label.querySelector('input');
    if (nested instanceof HTMLInputElement) return nested;
  }
  throw new Error(`Input not found for label: ${labelText}`);
}

function makeDocRecord(id: string, title: string, attachmentIds: string[]): VaultRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      revision: 3,
      kind: 'document',
      policy: {
        storage: 'VAULT',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:05:00.000Z',
      state: 'active',
      lineage: [],
      origin: 'captured',
    },
    payload: {
      title,
      tags: [],
      capturedAt: '2026-11-29T10:00:00.000Z',
      mime: 'text/plain',
      hash: null,
      fields: {
        text: '',
        attachmentIds,
      },
    },
  } as VaultRecord;
}

function makeNoteRecord(id: string, title: string, text: string): VaultRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      revision: 4,
      kind: 'note',
      policy: {
        storage: 'VAULT',
        egress: 'NEVER',
        sync: 'NEVER',
        version: 1,
      },
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:05:00.000Z',
      state: 'active',
      lineage: [],
      origin: 'captured',
    },
    payload: {
      title,
      tags: [],
      capturedAt: '2026-11-29T10:00:00.000Z',
      mime: null,
      hash: null,
      fields: { text },
    },
  } as VaultRecord;
}

function createDetailVaultMock(changePasswordImpl?: (oldPw: string, nextPw: string) => Promise<void>) {
  let view: VaultView = Object.freeze({
    configured: true,
    unlocked: true,
    pending: false,
    generation: 1,
  });
  const listeners = new Set<() => void>();

  const doc = makeDocRecord('doc-1', 'Encrypted Tax Memo.txt', ['att-77']);
  const note = makeNoteRecord('note-1', 'Vault Strategy Note', 'Private strategy details');
  const records = new Map<string, VaultRecord>([
    ['doc-1', doc],
    ['note-1', note],
  ]);

  const emit = (patch: Partial<VaultView>) => {
    view = Object.freeze({
      ...view,
      ...patch,
      generation: patch.generation ?? view.generation + 1,
    });
    for (const fn of listeners) fn();
  };

  const vault = {
    subscribe: vi.fn((fn: () => void) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    }),
    snapshot: () => view,
    list: vi.fn(async () =>
      Array.from(records.values()).map(r => ({
        id: r.metadata.id,
        title: r.payload.title,
        kind: r.metadata.kind as 'note' | 'chat' | 'secret' | 'document',
        revision: r.metadata.revision,
      })),
    ),
    reveal: vi.fn(async (id: string) => {
      const found = records.get(id);
      if (!found) throw new Error('NOT_FOUND');
      return found;
    }),
    previewAttachment: vi.fn(async (recordId: string, attachmentId: string, confirmed: boolean) => {
      void recordId;
      void attachmentId;
      void confirmed;
      return 'DECRYPTED-ATTACHMENT-CANARY-9912';
    }),
    setBackupPermission: vi.fn(async () => {}),
    remove: vi.fn(async (id: string) => {
      records.delete(id);
    }),
    changePassword: vi.fn(
      changePasswordImpl ??
        (async () => {
          emit({ unlocked: false });
        }),
    ),
    capture: vi.fn(async () => {}),
    replace: vi.fn(async () => {}),
    appendChat: vi.fn(async () => {}),
    captureDocument: vi.fn(async () => {}),
    deferCloudReview: vi.fn(async () => {}),
    loadCloudReview: vi.fn(async () => null),
  } as unknown as VaultWorkspace;

  return { vault, emit };
}

describe('UI-08.04 Vault password, attachment and secret detail', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('gates encrypted attachment preview behind UiDialog confirmation and clears preview immediately on Hide preview or lock without copy/export controls', async () => {
    const { vault, emit } = createDetailVaultMock();
    const confirmSpy = vi.spyOn(window, 'confirm');

    const view = renderIntoBody(
      createElement(VaultRecords, {
        vault,
        moveEnabled: true,
        syncEnabled: true,
        onReverse: vi.fn(async () => {}),
        onResume: vi.fn(async () => {}),
        onSync: vi.fn(async () => {}),
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const docRow = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Encrypted Tax Memo.txt'),
      ) as HTMLButtonElement;
      await act(async () => {
        docRow.click();
      });

      const previewTrigger = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Preview text attachment',
      ) as HTMLButtonElement;
      expect(previewTrigger).toBeDefined();

      act(() => {
        previewTrigger.click();
      });

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(vault.previewAttachment).not.toHaveBeenCalled();

      let dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toMatch(/encrypted attachment/i);

      // Cancel does not call previewAttachment
      const cancelBtn = Array.from(dialog!.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;
      act(() => {
        cancelBtn.click();
      });
      expect(vault.previewAttachment).not.toHaveBeenCalled();

      // Confirm reveals attachment inside dismissible monospace card
      act(() => {
        previewTrigger.click();
      });
      dialog = document.body.querySelector('[role="dialog"]')!;
      const confirmPreviewBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Reveal attachment preview',
      ) as HTMLButtonElement;
      await act(async () => {
        confirmPreviewBtn.click();
      });

      expect(vault.previewAttachment).toHaveBeenCalledTimes(1);
      expect(vault.previewAttachment).toHaveBeenCalledWith('doc-1', 'att-77', true);
      expect(view.host.querySelector('.vl-vault-preview-card')).not.toBeNull();
      expect(view.host.textContent).toContain('DECRYPTED-ATTACHMENT-CANARY-9912');

      // Zero copy/export controls inside Vault
      const allButtons = Array.from(view.host.querySelectorAll('button')).map(
        b => b.textContent?.trim() ?? '',
      );
      expect(allButtons.some(label => /copy|export/i.test(label))).toBe(false);

      // Hide preview wipes preview from DOM immediately
      const hideBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Hide preview',
      ) as HTMLButtonElement;
      expect(hideBtn).toBeDefined();
      act(() => {
        hideBtn.click();
      });
      expect(view.host.textContent).not.toContain('DECRYPTED-ATTACHMENT-CANARY-9912');
      expect(view.host.querySelector('.vl-vault-preview-card')).toBeNull();

      // Reveal again and verify Vault lock also wipes preview immediately
      act(() => {
        previewTrigger.click();
      });
      dialog = document.body.querySelector('[role="dialog"]')!;
      const confirmAgainBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Reveal attachment preview',
      ) as HTMLButtonElement;
      await act(async () => {
        confirmAgainBtn.click();
      });
      expect(view.host.textContent).toContain('DECRYPTED-ATTACHMENT-CANARY-9912');

      act(() => {
        emit({ unlocked: false });
      });
      expect(view.host.textContent).not.toContain('DECRYPTED-ATTACHMENT-CANARY-9912');
    } finally {
      view.unmount();
    }
  });

  it('provides a collapsible Change password card that clears inputs on cancel and synchronously before Change and lock without echoing passwords on failure or mutating records', async () => {
    const oldSecret = 'Old-Vault-Pass-4481!';
    const nextSecret = 'New-Vault-Pass-8829!';
    const { vault } = createDetailVaultMock(async () => {
      throw new Error('INVALID_CURRENT_PASSWORD');
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const view = renderIntoBody(
      createElement(VaultRecords, {
        vault,
        moveEnabled: true,
        syncEnabled: true,
        onReverse: vi.fn(async () => {}),
        onResume: vi.fn(async () => {}),
        onSync: vi.fn(async () => {}),
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const toggleBtn = Array.from(view.host.querySelectorAll('button')).find(
        b =>
          b.getAttribute('aria-expanded') !== null &&
          b.textContent?.includes('Change password'),
      ) as HTMLButtonElement;
      expect(toggleBtn).toBeDefined();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');

      // Expand Change password section
      act(() => {
        toggleBtn.click();
      });
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('true');

      let currentInput = findInputByLabel(view.host, 'Current password');
      let newInput = findInputByLabel(view.host, 'New password');

      // Typing then cancelling clears inputs and collapses without calling changePassword
      act(() => {
        setNativeInputValue(currentInput, oldSecret);
        setNativeInputValue(newInput, nextSecret);
      });
      const cancelPwBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel password change',
      ) as HTMLButtonElement;
      act(() => {
        cancelPwBtn.click();
      });
      expect(vault.changePassword).not.toHaveBeenCalled();
      expect(toggleBtn.getAttribute('aria-expanded')).toBe('false');
      expect(view.host.textContent).not.toContain(oldSecret);
      expect(view.host.textContent).not.toContain(nextSecret);

      // Expand again and submit failing password change
      act(() => {
        toggleBtn.click();
      });
      currentInput = findInputByLabel(view.host, 'Current password');
      newInput = findInputByLabel(view.host, 'New password');
      expect(currentInput.value).toBe('');
      expect(newInput.value).toBe('');

      act(() => {
        setNativeInputValue(currentInput, oldSecret);
        setNativeInputValue(newInput, nextSecret);
      });
      const changeBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Change and lock',
      ) as HTMLButtonElement;

      await act(async () => {
        changeBtn.click();
      });

      expect(vault.changePassword).toHaveBeenCalledTimes(1);
      expect(vault.changePassword).toHaveBeenCalledWith(oldSecret, nextSecret);
      expect(currentInput.value).toBe('');
      expect(newInput.value).toBe('');

      // Safe role="alert" rendered; zero password echo in DOM or console; existing records untouched
      const alert = view.host.querySelector('[role="alert"]');
      expect(alert).not.toBeNull();
      expect(view.host.textContent).not.toContain(oldSecret);
      expect(view.host.textContent).not.toContain(nextSecret);
      expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(oldSecret);
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain(oldSecret);
      expect(vault.remove).not.toHaveBeenCalled();
      expect(view.host.textContent).toContain('Vault Strategy Note');
    } finally {
      view.unmount();
    }
  });

  it('requires destructive UiDialog confirmation with .vlbak backup caveat before deleting a protected record, and gates governance actions behind dialogs', async () => {
    const { vault } = createDetailVaultMock();
    const confirmSpy = vi.spyOn(window, 'confirm');
    const onSync = vi.fn(async () => {});

    const view = renderIntoBody(
      createElement(VaultRecords, {
        vault,
        moveEnabled: true,
        syncEnabled: true,
        onReverse: vi.fn(async () => {}),
        onResume: vi.fn(async () => {}),
        onSync,
      }),
    );

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const noteBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Vault Strategy Note'),
      ) as HTMLButtonElement;
      await act(async () => {
        noteBtn.click();
      });

      // Stage encrypted sync uses UiDialog instead of window.confirm
      const syncBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Stage encrypted sync',
      ) as HTMLButtonElement;
      act(() => {
        syncBtn.click();
      });
      expect(confirmSpy).not.toHaveBeenCalled();
      let dialog = document.body.querySelector('[role="dialog"]')!;
      expect(dialog).not.toBeNull();
      const cancelSyncBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;
      act(() => {
        cancelSyncBtn.click();
      });
      expect(onSync).not.toHaveBeenCalled();

      // Delete protected record uses destructive UiDialog warning about local history and .vlbak backups
      const deleteTrigger = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Delete protected record',
      ) as HTMLButtonElement;
      act(() => {
        deleteTrigger.click();
      });
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(vault.remove).not.toHaveBeenCalled();

      dialog = document.body.querySelector('[role="dialog"]')!;
      expect(dialog).not.toBeNull();
      expect(dialog.textContent).toMatch(/local history/i);
      expect(dialog.textContent).toMatch(/\.vlbak|backups/i);

      // Cancel leaves record intact
      const cancelDelBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;
      act(() => {
        cancelDelBtn.click();
      });
      expect(vault.remove).not.toHaveBeenCalled();

      // Confirm deletes record once
      act(() => {
        deleteTrigger.click();
      });
      dialog = document.body.querySelector('[role="dialog"]')!;
      const confirmDelBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Confirm delete',
      ) as HTMLButtonElement;
      await act(async () => {
        confirmDelBtn.click();
      });

      expect(vault.remove).toHaveBeenCalledTimes(1);
      expect(vault.remove).toHaveBeenCalledWith('note-1', 4, true);
      expect(view.host.textContent).not.toContain('Vault Strategy Note');
    } finally {
      view.unmount();
    }
  });
});
