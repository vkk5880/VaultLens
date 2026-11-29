// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { VaultRecord } from '../../src/core/crypto/vault-repository';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { VaultView, VaultWorkspace } from '../../src/core/knowledge/vault-workspace';
import { VaultDrawer } from '../../src/components/VaultDrawer';
import { VaultPanel } from '../../src/components/VaultPanel';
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

function setNativeInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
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

function makeRecord(
  id: string,
  kind: 'note' | 'chat' | 'secret' | 'document',
  title: string,
  text: string,
  overrides?: {
    egress?: 'NEVER' | 'CIPHERTEXT_ONLY';
    sync?: 'NEVER' | 'CIPHERTEXT_OPT_IN';
    mime?: string | null;
    hash?: string | null;
    lineage?: Array<{ id: string; profileId: string; revision: number; policyVersion: number }>;
  },
): VaultRecord {
  const fields =
    kind === 'chat'
      ? {
          text,
          turns: text
            ? [
                {
                  id: '00000000-0000-4000-8000-000000000099',
                  parentId: null,
                  branchId: '00000000-0000-4000-8000-000000000098',
                  role: 'user' as const,
                  text,
                  status: 'complete' as const,
                  evidence: [],
                },
              ]
            : [],
        }
      : kind === 'document'
        ? { text: '', attachmentIds: ['att-1'] }
        : { text };

  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      revision: 2,
      kind,
      policy: {
        storage: 'VAULT',
        egress: overrides?.egress ?? 'NEVER',
        sync: overrides?.sync ?? 'NEVER',
        version: 1,
      },
      createdAt: '2026-11-29T10:00:00.000Z',
      updatedAt: '2026-11-29T10:05:00.000Z',
      state: 'active',
      lineage: overrides?.lineage ?? [],
      origin: 'captured',
    },
    payload: {
      title,
      tags: [],
      capturedAt: '2026-11-29T10:00:00.000Z',
      mime: overrides?.mime !== undefined ? overrides.mime : kind === 'document' ? 'application/pdf' : null,
      hash: overrides?.hash ?? null,
      fields,
    },
  } as VaultRecord;
}

describe('RW-09 Vault real-world UX & security fixes', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('shows qualitative passphrase strength and confirmation match hints during setup and wipes them immediately on submit', async () => {
    const onUnlock = vi.fn(async () => {});
    const view = renderIntoBody(
      createElement(VaultDrawer, {
        configured: false,
        unlocked: false,
        pending: false,
        onUnlock,
        onLock: vi.fn(async () => {}),
      }),
    );

    try {
      const pwInput = findInputByLabel(view.host, 'Password');
      const confirmInput = findInputByLabel(view.host, 'Confirm password');

      // Initially hidden
      expect(view.host.querySelector('.vl-vault-strength')).toBeNull();

      // Weak passphrase
      act(() => {
        setNativeInputValue(pwInput, 'abc');
      });
      expect(view.host.querySelector('.vl-vault-strength')?.textContent).toContain('Weak');
      expect(view.host.textContent).not.toContain('3 characters');

      // Strong passphrase + matching confirmation
      act(() => {
        setNativeInputValue(pwInput, 'Strong-Vault-Passphrase-2026!');
        setNativeInputValue(confirmInput, 'Strong-Vault-Passphrase-2026');
      });
      expect(view.host.querySelector('.vl-vault-strength')?.textContent).toContain('Strong');
      expect(view.host.textContent).toContain('Passphrases do not match yet.');

      act(() => {
        setNativeInputValue(confirmInput, 'Strong-Vault-Passphrase-2026!');
      });
      expect(view.host.textContent).toContain('Passphrases match.');

      const createBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Create Vault',
      ) as HTMLButtonElement;
      await act(async () => {
        createBtn.click();
      });

      expect(onUnlock).toHaveBeenCalledTimes(1);
      expect(view.host.querySelector('.vl-vault-strength')).toBeNull();
      expect(view.host.textContent).not.toContain('Passphrases match.');
    } finally {
      view.unmount();
    }
  });

  it('surfaces status feedback across generation bumps in VaultPanel and reports password-change lock outcomes on VaultDrawer', async () => {
    let state: VaultView = Object.freeze({
      configured: true,
      unlocked: true,
      pending: false,
      generation: 1,
    });
    const listeners = new Set<() => void>();
    const emit = (patch: Partial<VaultView>) => {
      state = Object.freeze({
        ...state,
        ...patch,
        generation: patch.generation ?? state.generation + 1,
      });
      for (const fn of listeners) fn();
    };

    const note = makeRecord('note-1', 'note', 'Tax Plan', 'Draft body');
    let failPasswordChange = true;

    const vault = {
      subscribe: vi.fn((fn: () => void) => {
        listeners.add(fn);
        return () => listeners.delete(fn);
      }),
      snapshot: () => state,
      unlock: vi.fn(async () => {
        emit({ unlocked: true, pending: false });
      }),
      lock: vi.fn(async () => {
        emit({ unlocked: false, pending: false });
      }),
      list: vi.fn(async () => [
        { id: 'note-1', title: note.payload.title, kind: 'note' as const, revision: 2 },
      ]),
      reveal: vi.fn(async () => note),
      replace: vi.fn(async () => {
        // Real VaultRepository.replace advances epoch and bumps generation
        emit({});
      }),
      changePassword: vi.fn(async () => {
        try {
          if (failPasswordChange) throw new Error('POLICY_DENIED');
        } finally {
          // Real VaultWorkspace.changePassword locks in finally block
          emit({ unlocked: false, pending: false });
        }
      }),
    } as unknown as VaultWorkspace;

    const workspace = {
      vaultMovesEnabled: true,
      syncEnabled: false,
      openVault: vi.fn(async () => vault),
    } as unknown as LocalWorkspace;

    const view = renderIntoBody(createElement(VaultPanel, { workspace }));

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      // Open note and save revision -> status survives generation bump
      const noteBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Tax Plan'),
      ) as HTMLButtonElement;
      await act(async () => {
        noteBtn.click();
      });

      const saveBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Save revision',
      ) as HTMLButtonElement;
      await act(async () => {
        saveBtn.click();
      });

      const statusEl = view.host.querySelector('[role="status"]');
      expect(statusEl?.textContent).toContain('Saved new encrypted revision.');

      // Failed changePassword that locks Vault surfaces clear alert on locked gate
      const togglePw = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.includes('Change password'),
      ) as HTMLButtonElement;
      act(() => {
        togglePw.click();
      });

      act(() => {
        setNativeInputValue(findInputByLabel(view.host, 'Current password'), 'wrong-old');
        setNativeInputValue(findInputByLabel(view.host, 'New password'), 'Next-Strong-2026!');
      });

      const changeLockBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Change and lock',
      ) as HTMLButtonElement;
      await act(async () => {
        changeLockBtn.click();
      });

      expect(view.host.querySelector('.vl-vault-gate')).not.toBeNull();
      expect(view.host.querySelector('[role="alert"]')?.textContent).toContain(
        'Current passphrase was incorrect',
      );
      expect(view.host.textContent).not.toContain('Saved new encrypted revision.');

      // Unlock again and succeed password change -> shows success notice on locked gate
      failPasswordChange = false;
      act(() => {
        setNativeInputValue(findInputByLabel(view.host, 'Password'), 'correct-old');
      });
      const unlockBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Unlock',
      ) as HTMLButtonElement;
      await act(async () => {
        unlockBtn.click();
      });

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const togglePw2 = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.includes('Change password'),
      ) as HTMLButtonElement;
      act(() => {
        togglePw2.click();
      });
      act(() => {
        setNativeInputValue(findInputByLabel(view.host, 'Current password'), 'correct-old');
        setNativeInputValue(findInputByLabel(view.host, 'New password'), 'Next-Strong-2026!');
      });
      const changeLockBtn2 = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Change and lock',
      ) as HTMLButtonElement;
      await act(async () => {
        changeLockBtn2.click();
      });

      expect(view.host.textContent).toContain('Vault passphrase updated and Vault locked.');
    } finally {
      view.unmount();
    }
  });

  it('validates drafts without wiping them, renders binary document metadata cleanly, locks backup-frozen editing, and dismisses secrets with Hide & close', async () => {
    const viewState: VaultView = Object.freeze({
      configured: true,
      unlocked: true,
      pending: false,
      generation: 1,
    });
    const pdfDoc = makeRecord('doc-pdf', 'document', 'invoice.pdf', '', {
      mime: 'application/pdf',
      hash: 'a'.repeat(64),
    });
    const backupNote = makeRecord('note-backup', 'note', 'Backup Frozen Note', 'Frozen body', {
      egress: 'CIPHERTEXT_ONLY',
    });
    const secretRec = makeRecord('sec-1', 'secret', 'API Token', 'secret-token-value');

    const records = new Map<string, VaultRecord>([
      ['doc-pdf', pdfDoc],
      ['note-backup', backupNote],
      ['sec-1', secretRec],
    ]);

    const vault = {
      subscribe: vi.fn(() => () => {}),
      snapshot: () => viewState,
      list: vi.fn(async () => [
        { id: 'doc-pdf', title: 'invoice.pdf', kind: 'document' as const, revision: 2 },
        { id: 'note-backup', title: 'Backup Frozen Note', kind: 'note' as const, revision: 2 },
        { id: 'sec-1', title: 'Protected secret', kind: 'secret' as const, revision: 2 },
      ]),
      reveal: vi.fn(async (id: string) => records.get(id)!),
      capture: vi.fn(async () => {}),
      captureDocument: vi.fn(async () => {}),
    } as unknown as VaultWorkspace;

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

      // Empty form submission shows inline alert without calling vault.capture
      const saveBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Save encrypted record',
      ) as HTMLButtonElement;
      act(() => {
        saveBtn.click();
      });
      expect(vault.capture).not.toHaveBeenCalled();
      expect(view.host.querySelector('[role="alert"]')?.textContent).toContain(
        'Enter a title or content before saving.',
      );

      // Select binary PDF document -> shows metadata summary instead of empty disabled textarea
      const docBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('invoice.pdf'),
      ) as HTMLButtonElement;
      await act(async () => {
        docBtn.click();
      });
      expect(view.host.querySelector('.vl-vault-doc-meta')?.textContent).toContain('application/pdf');
      expect(view.host.querySelector('.vl-vault-doc-meta')?.textContent).toContain('aaaaaaaaaaaa');
      expect(view.host.querySelector('textarea')).toBeNull();

      // Select backup-permitted note -> Save revision is disabled with explanation
      const frozenBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Backup Frozen Note'),
      ) as HTMLButtonElement;
      await act(async () => {
        frozenBtn.click();
      });
      const saveRevBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Save revision',
      ) as HTMLButtonElement;
      expect(saveRevBtn.disabled).toBe(true);
      expect(view.host.textContent).toContain('Editing is locked while encrypted backup is permitted');

      // Reveal secret then dismiss with Hide & close (and verify zero copy/export buttons)
      const secBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Protected secret'),
      ) as HTMLButtonElement;
      act(() => {
        secBtn.click();
      });
      const confirmReveal = Array.from(
        document.body.querySelector('[role="dialog"]')!.querySelectorAll('button'),
      ).find(b => b.textContent?.trim() === 'Reveal secret') as HTMLButtonElement;
      await act(async () => {
        confirmReveal.click();
      });
      expect(view.host.querySelector('textarea')?.value).toBe('secret-token-value');

      const allButtons = Array.from(view.host.querySelectorAll('button')).map(
        b => b.textContent?.trim() ?? '',
      );
      expect(allButtons.some(label => /copy|export/i.test(label))).toBe(false);

      const hideCloseBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Hide & close',
      ) as HTMLButtonElement;
      act(() => {
        hideCloseBtn.click();
      });
      expect(view.host.querySelector('textarea')?.value).toBe('');
      expect(view.host.textContent).not.toContain('secret-token-value');
    } finally {
      view.unmount();
    }
  });
});
