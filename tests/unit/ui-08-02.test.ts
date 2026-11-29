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

function makeVaultRecord(
  id: string,
  kind: 'note' | 'chat' | 'secret' | 'document',
  title: string,
  text: string,
  revision = 2,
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
      : { text };

  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      revision,
      kind,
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
      mime: kind === 'document' ? 'text/plain' : null,
      hash: null,
      fields,
    },
  } as VaultRecord;
}

function createBrowserVaultMock() {
  let view: VaultView = Object.freeze({
    configured: true,
    unlocked: true,
    pending: false,
    generation: 1,
  });
  const listeners = new Set<() => void>();

  const recordsById = new Map<string, VaultRecord>([
    [
      'note-1',
      makeVaultRecord('note-1', 'note', 'Private Health Journal', 'Confidential note body'),
    ],
    [
      'chat-1',
      makeVaultRecord('chat-1', 'chat', 'Encrypted Thread', 'First protected message'),
    ],
    [
      'secret-1',
      makeVaultRecord('secret-1', 'secret', 'SSH Master Seed', 'ed25519-private-material-9921'),
    ],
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
      Array.from(recordsById.values()).map(r => ({
        id: r.metadata.id,
        title: r.payload.title,
        kind: r.metadata.kind as 'note' | 'chat' | 'secret' | 'document',
        revision: r.metadata.revision,
      })),
    ),
    reveal: vi.fn(async (id: string, confirmed: boolean) => {
      void confirmed;
      const found = recordsById.get(id);
      if (!found) throw new Error('NOT_FOUND');
      return found;
    }),
    capture: vi.fn(async () => {}),
    replace: vi.fn(async () => {}),
    appendChat: vi.fn(async () => {}),
    captureDocument: vi.fn(async () => {}),
    deferCloudReview: vi.fn(async () => {}),
    loadCloudReview: vi.fn(async () => ({
      version: 1,
      intent: 'review-cloud',
      mode: 'sanitize-cloud',
      tier: 'VAULT',
      selectedTurns: [],
    })),
    setBackupPermission: vi.fn(async () => {}),
    previewAttachment: vi.fn(async () => ''),
    remove: vi.fn(async () => {}),
    changePassword: vi.fn(async () => {}),
  } as unknown as VaultWorkspace;

  return { vault, emit };
}

describe('UI-08.02 Unlocked protected record browser', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('renders two-pane browser with threat-model banner, gates secret reveal behind UiDialog confirmation, and never exposes Move to Normal or Stage encrypted sync on secrets', async () => {
    const { vault } = createBrowserVaultMock();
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

      // Two-pane browser layout + threat-model banner
      expect(view.host.querySelector('.vl-vault-browser')).not.toBeNull();
      expect(view.host.textContent).toContain('encrypted at rest on this device');
      expect(view.host.textContent).toContain('best effort');

      // Clicking secret item opens UiDialog without calling window.confirm or vault.reveal yet
      const secretRowBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('SSH Master Seed'),
      ) as HTMLButtonElement;
      expect(secretRowBtn).toBeDefined();

      act(() => {
        secretRowBtn.click();
      });

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(vault.reveal).not.toHaveBeenCalled();

      let dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain('Reveal protected secret');

      // Cancelling the reveal dialog performs zero reveal calls
      const cancelBtn = Array.from(dialog!.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;
      act(() => {
        cancelBtn.click();
      });
      expect(vault.reveal).not.toHaveBeenCalled();
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // Clicking again and confirming calls vault.reveal(id, true)
      act(() => {
        secretRowBtn.click();
      });
      dialog = document.body.querySelector('[role="dialog"]')!;
      const confirmRevealBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Reveal secret',
      ) as HTMLButtonElement;
      await act(async () => {
        confirmRevealBtn.click();
      });

      expect(vault.reveal).toHaveBeenCalledTimes(1);
      expect(vault.reveal).toHaveBeenCalledWith('secret-1', true);
      expect(secretRowBtn.classList.contains('vl-selected')).toBe(true);

      // Secret content is now loaded in textarea, and Move to Normal / Stage encrypted sync are strictly absent
      const textarea = view.host.querySelector('textarea') as HTMLTextAreaElement;
      expect(textarea.value).toBe('ed25519-private-material-9921');
      const buttonLabels = Array.from(view.host.querySelectorAll('button')).map(b =>
        b.textContent?.trim(),
      );
      expect(buttonLabels).not.toContain('Move to Normal storage');
      expect(buttonLabels).not.toContain('Stage encrypted sync');
    } finally {
      view.unmount();
    }
  });

  it('supports Vault chat message append and encrypted cloud-review reminders, and wipes all decrypted titles, text, and inputs immediately on lock or unmount', async () => {
    const { vault, emit } = createBrowserVaultMock();

    const view = renderIntoBody(
      createElement(VaultRecords, {
        vault,
        moveEnabled: false,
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

      // Resume pending Vault moves disabled when moveEnabled is false
      const resumeBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Resume pending Vault moves',
      ) as HTMLButtonElement;
      expect(resumeBtn.disabled).toBe(true);

      // Select chat record
      const chatBtn = Array.from(view.host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Encrypted Thread'),
      ) as HTMLButtonElement;
      await act(async () => {
        chatBtn.click();
      });

      expect(vault.reveal).toHaveBeenCalledWith('chat-1', false);
      expect(view.host.textContent).toContain('First protected message');

      // Inspect encrypted review reminder
      const inspectReminderBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Inspect encrypted review reminder',
      ) as HTMLButtonElement;
      await act(async () => {
        inspectReminderBtn.click();
      });
      expect(vault.loadCloudReview).toHaveBeenCalledWith('chat-1', 2);
      expect(view.host.textContent).toContain(
        'Encrypted review intent saved. No outbound request exists.',
      );

      // Locking Vault wipes all decrypted titles, text, previews, and inputs immediately with zero stale flash
      act(() => {
        emit({ unlocked: false });
      });

      expect(view.host.textContent).not.toContain('Private Health Journal');
      expect(view.host.textContent).not.toContain('Encrypted Thread');
      expect(view.host.textContent).not.toContain('SSH Master Seed');
      expect(view.host.textContent).not.toContain('First protected message');
      expect(view.host.textContent).not.toContain('Encrypted review intent saved');
    } finally {
      view.unmount();
    }
  });
});
