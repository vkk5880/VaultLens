// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecordActions } from '../../src/components/RecordActions';
import type { NormalRecord } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRecord(
  id: string,
  revision: number,
  kind: NormalRecord['metadata']['kind'] = 'chat',
  egress: NormalRecord['metadata']['policy']['egress'] = 'NEVER',
  title = 'Project Alpha',
): NormalRecord {
  const fields =
    kind === 'chat' ? { text: '', turns: [] } : { text: 'Body text' };
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind,
      revision,
      policy: {
        storage: 'NORMAL',
        egress,
        sync: egress === 'NEVER' ? 'NEVER' : 'CIPHERTEXT_OPT_IN',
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
      fields,
    },
  } as NormalRecord;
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

describe('UI-03.03 selected-record action panel', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('renders human-friendly policy pills, tucks technical metadata inside <details>, and validates Rename modal before calling onRename once', async () => {
    const id = '11111111-1111-4111-8111-111111111111';
    const record = makeRecord(id, 4, 'chat', 'APPROVED_CLOUD', 'Quarterly Review');
    const renameSpy = vi.fn(async () => {});
    const onMoveSpy = vi.fn(async () => {});
    const onDeleteSpy = vi.fn(async () => {});

    const view = renderIntoBody(
      createElement(RecordActions, {
        record,
        selectedPrivacy: {
          id,
          revision: 4,
          locked: false,
          pending: false,
          remoteCleanupPending: false,
        },
        vaultMovesEnabled: true,
        moving: false,
        onRename: renameSpy,
        onMoveToVault: onMoveSpy,
        onDelete: onDeleteSpy,
      }),
    );

    try {
      expect(view.host.textContent).toContain('Quarterly Review');
      expect(view.host.textContent).toContain('Reviewed cloud eligible');

      const details = view.host.querySelector('details');
      expect(details).not.toBeNull();
      expect(details!.open).toBe(false);
      expect(details!.textContent).toContain('Revision 4');
      expect(details!.textContent).toContain('APPROVED_CLOUD');

      // Open Rename dialog without window.prompt
      const promptSpy = vi.spyOn(window, 'prompt');
      const renameTrigger = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Rename chat',
      )!;
      act(() => {
        renameTrigger.click();
      });
      expect(promptSpy).not.toHaveBeenCalled();

      const dialog = document.body.querySelector('[role="dialog"]')!;
      expect(dialog).not.toBeNull();
      const input = dialog.querySelector('input') as HTMLInputElement;
      const submitBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.getAttribute('type') === 'submit',
      ) as HTMLButtonElement;

      // Whitespace-only title is rejected
      act(() => {
        setNativeInputValue(input, '   ');
      });
      await act(async () => {
        submitBtn.click();
      });
      expect(renameSpy).not.toHaveBeenCalled();
      expect(dialog.textContent).toMatch(/enter a title/i);

      // Over-256 char title is rejected
      act(() => {
        setNativeInputValue(input, 'a'.repeat(257));
      });
      await act(async () => {
        submitBtn.click();
      });
      expect(renameSpy).not.toHaveBeenCalled();
      expect(dialog.textContent).toMatch(/256/);

      // Valid title submits once
      act(() => {
        setNativeInputValue(input, 'Updated Strategy Thread');
      });
      await act(async () => {
        submitBtn.click();
      });
      expect(renameSpy).toHaveBeenCalledTimes(1);
      expect(renameSpy).toHaveBeenCalledWith('Updated Strategy Thread');
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('uses an explicit destructive Delete modal explaining pending cleanup and remote copies, with Cancel performing zero writes', async () => {
    const id = '22222222-2222-4222-8222-222222222222';
    const record = makeRecord(id, 7, 'note', 'NEVER', 'Local Note');
    const onDeleteSpy = vi.fn(async () => {});

    const view = renderIntoBody(
      createElement(RecordActions, {
        record,
        selectedPrivacy: {
          id,
          revision: 7,
          locked: true,
          pending: false,
          remoteCleanupPending: false,
        },
        vaultMovesEnabled: true,
        moving: false,
        onMoveToVault: vi.fn(async () => {}),
        onDelete: onDeleteSpy,
      }),
    );

    try {
      expect(view.host.textContent).toContain('Device only');
      const confirmSpy = vi.spyOn(window, 'confirm');

      const deleteTrigger = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Delete selected record',
      ) as HTMLButtonElement;
      expect(deleteTrigger.disabled).toBe(false);

      act(() => {
        deleteTrigger.click();
      });
      expect(confirmSpy).not.toHaveBeenCalled();

      let dialog = document.body.querySelector('[role="dialog"]')!;
      expect(dialog).not.toBeNull();
      expect(dialog.textContent).toMatch(/cleanup.*pending/i);
      expect(dialog.textContent).toMatch(/remote copies|earlier backups/i);

      // Cancel performs zero writes
      const cancelBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;
      act(() => {
        cancelBtn.click();
      });
      expect(onDeleteSpy).not.toHaveBeenCalled();
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // Confirm delete calls onDelete once
      act(() => {
        deleteTrigger.click();
      });
      dialog = document.body.querySelector('[role="dialog"]')!;
      const confirmDeleteBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Confirm delete',
      ) as HTMLButtonElement;
      await act(async () => {
        confirmDeleteBtn.click();
      });
      expect(onDeleteSpy).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('disables Move to Vault and Delete when selectedPrivacy is missing, mismatched in id/revision, or moving is true', () => {
    const id = '33333333-3333-4333-8333-333333333333';
    const record = makeRecord(id, 3, 'chat', 'CIPHERTEXT_ONLY', 'Vault Candidate');

    const view = renderIntoBody(
      createElement(RecordActions, {
        record,
        selectedPrivacy: null,
        vaultMovesEnabled: true,
        moving: false,
        onRename: vi.fn(async () => {}),
        onMoveToVault: vi.fn(async () => {}),
        onDelete: vi.fn(async () => {}),
      }),
    );

    try {
      expect(view.host.textContent).toContain('Encrypted transfer only');

      const buttons = () => Array.from(view.host.querySelectorAll('button'));
      const moveBtn = () => buttons().find(b => b.textContent?.includes('Move'))!;
      const deleteBtn = () => buttons().find(b => b.textContent?.trim() === 'Delete selected record')!;

      // Missing selectedPrivacy
      expect(moveBtn().disabled).toBe(true);
      expect(deleteBtn().disabled).toBe(true);

      // Mismatched revision
      view.rerender(
        createElement(RecordActions, {
          record,
          selectedPrivacy: {
            id,
            revision: 2,
            locked: false,
            pending: false,
            remoteCleanupPending: false,
          },
          vaultMovesEnabled: true,
          moving: false,
          onRename: vi.fn(async () => {}),
          onMoveToVault: vi.fn(async () => {}),
          onDelete: vi.fn(async () => {}),
        }),
      );
      expect(moveBtn().disabled).toBe(true);
      expect(deleteBtn().disabled).toBe(true);

      // Mismatched id
      view.rerender(
        createElement(RecordActions, {
          record,
          selectedPrivacy: {
            id: '44444444-4444-4444-8444-444444444444',
            revision: 3,
            locked: false,
            pending: false,
            remoteCleanupPending: false,
          },
          vaultMovesEnabled: true,
          moving: false,
          onRename: vi.fn(async () => {}),
          onMoveToVault: vi.fn(async () => {}),
          onDelete: vi.fn(async () => {}),
        }),
      );
      expect(moveBtn().disabled).toBe(true);
      expect(deleteBtn().disabled).toBe(true);

      // Matching id & revision, but moving === true
      view.rerender(
        createElement(RecordActions, {
          record,
          selectedPrivacy: {
            id,
            revision: 3,
            locked: false,
            pending: false,
            remoteCleanupPending: false,
          },
          vaultMovesEnabled: true,
          moving: true,
          onRename: vi.fn(async () => {}),
          onMoveToVault: vi.fn(async () => {}),
          onDelete: vi.fn(async () => {}),
        }),
      );
      expect(moveBtn().disabled).toBe(true);
      expect(deleteBtn().disabled).toBe(true);

      // Matching id & revision, moving === false, unlocked -> enabled
      view.rerender(
        createElement(RecordActions, {
          record,
          selectedPrivacy: {
            id,
            revision: 3,
            locked: false,
            pending: false,
            remoteCleanupPending: false,
          },
          vaultMovesEnabled: true,
          moving: false,
          onRename: vi.fn(async () => {}),
          onMoveToVault: vi.fn(async () => {}),
          onDelete: vi.fn(async () => {}),
        }),
      );
      expect(moveBtn().disabled).toBe(false);
      expect(deleteBtn().disabled).toBe(false);
    } finally {
      view.unmount();
    }
  });
});
