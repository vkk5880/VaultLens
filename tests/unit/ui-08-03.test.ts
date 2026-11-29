// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChatPrivacyAction } from '../../src/components/ChatPrivacyAction';
import { RecordActions } from '../../src/components/RecordActions';
import type { NormalRecord } from '../../src/core/storage/schema';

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

function makeRecord(id: string, revision: number): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind: 'chat',
      revision,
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
      title: 'Sensitive Planning Chat',
      tags: [],
      capturedAt: '2026-11-29T09:00:00.000Z',
      mime: null,
      hash: null,
      fields: { text: '', turns: [] },
    },
  } as NormalRecord;
}

describe('UI-08.03 Vault move and cleanup actions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('disables Move to Vault with distinct accurate explanations for locked, !enabled, and pending states, and surfaces warning banners for pending and remoteCleanupPending', () => {
    const onMove = vi.fn(async () => {});

    // 1. Locked state
    const view = renderIntoBody(
      createElement(ChatPrivacyAction, {
        locked: true,
        enabled: true,
        pending: false,
        remoteCleanupPending: false,
        onMove,
      }),
    );

    try {
      const moveBtn = () =>
        Array.from(view.host.querySelectorAll('button')).find(b =>
          b.textContent?.includes('Move'),
        ) as HTMLButtonElement;

      expect(moveBtn().disabled).toBe(true);
      expect(view.host.textContent).toContain('Vault locked — unlock Vault to move');

      // 2. !enabled state
      view.rerender(
        createElement(ChatPrivacyAction, {
          locked: false,
          enabled: false,
          pending: false,
          remoteCleanupPending: false,
          onMove,
        }),
      );
      expect(moveBtn().disabled).toBe(true);
      expect(view.host.textContent).toContain(
        'Vault moves unavailable until storage cleanup is verified',
      );

      // 3. pending + remoteCleanupPending states render warning surfaces rather than completion
      view.rerender(
        createElement(ChatPrivacyAction, {
          locked: false,
          enabled: true,
          pending: true,
          remoteCleanupPending: true,
          onMove,
        }),
      );
      expect(moveBtn().disabled).toBe(true);
      expect(moveBtn().getAttribute('aria-busy')).toBe('true');
      expect(moveBtn().textContent).toContain('Move pending');
      expect(view.host.textContent).toContain(
        'Remote cleanup pending; previous copies are not yet confirmed deleted',
      );
      const warningBanners = view.host.querySelectorAll('.vl-banner--warning, .vl-pill--warning');
      expect(warningBanners.length).toBeGreaterThanOrEqual(2);
      expect(view.host.querySelector('.vl-banner--privacy, .vl-pill--privacy')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('replaces window.confirm with an accessible UiDialog explaining destination, prerequisites, and consequences; Cancel makes zero calls and Confirm invokes onMove once without auto-retry', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    let resolveMove!: () => void;
    const onMove = vi.fn(
      () =>
        new Promise<void>(resolve => {
          resolveMove = resolve;
        }),
    );

    const record = makeRecord('55555555-5555-4555-8555-555555555555', 5);
    const view = renderIntoBody(
      createElement(RecordActions, {
        record,
        selectedPrivacy: {
          id: record.metadata.id,
          revision: 5,
          locked: false,
          pending: false,
          remoteCleanupPending: true,
        },
        vaultMovesEnabled: true,
        moving: false,
        onMoveToVault: onMove,
        onDelete: vi.fn(async () => {}),
      }),
    );

    try {
      expect(view.host.textContent).toContain(
        'Remote cleanup pending; previous copies are not yet confirmed deleted',
      );

      const moveTrigger = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Move to Vault',
      ) as HTMLButtonElement;
      expect(moveTrigger.disabled).toBe(false);

      act(() => {
        moveTrigger.click();
      });

      expect(confirmSpy).not.toHaveBeenCalled();
      expect(onMove).not.toHaveBeenCalled();

      let dialog = document.body.querySelector('[role="dialog"]');
      expect(dialog).not.toBeNull();
      expect(dialog?.textContent).toContain('Encrypted local Vault');
      expect(dialog?.textContent).toMatch(/Unlocked Vault/i);
      expect(dialog?.textContent).toMatch(/fenced immediately/i);
      expect(dialog?.textContent).toMatch(/cleanup.*pending/i);
      expect(dialog?.textContent).toMatch(/remote copies|backups/i);

      // Cancel makes zero calls
      const cancelBtn = Array.from(dialog!.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Cancel',
      ) as HTMLButtonElement;
      act(() => {
        cancelBtn.click();
      });
      expect(onMove).not.toHaveBeenCalled();
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // Re-open and confirm; single-flight guard blocks duplicate clicks while in flight
      act(() => {
        moveTrigger.click();
      });
      dialog = document.body.querySelector('[role="dialog"]')!;
      const confirmMoveBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Confirm move to Vault',
      ) as HTMLButtonElement;

      act(() => {
        confirmMoveBtn.click();
        confirmMoveBtn.click();
      });
      expect(onMove).toHaveBeenCalledTimes(1);

      await act(async () => {
        resolveMove();
      });
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();

      // Failed move surfaces alert and never auto-retries
      const failingMove = vi.fn(async () => {
        throw new Error('VAULT_LOCKED');
      });
      view.rerender(
        createElement(RecordActions, {
          record,
          selectedPrivacy: {
            id: record.metadata.id,
            revision: 5,
            locked: false,
            pending: false,
            remoteCleanupPending: false,
          },
          vaultMovesEnabled: true,
          moving: false,
          onMoveToVault: failingMove,
          onDelete: vi.fn(async () => {}),
        }),
      );

      act(() => {
        moveTrigger.click();
      });
      dialog = document.body.querySelector('[role="dialog"]')!;
      const retryConfirmBtn = Array.from(dialog.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Confirm move to Vault',
      ) as HTMLButtonElement;
      await act(async () => {
        retryConfirmBtn.click();
      });

      expect(failingMove).toHaveBeenCalledTimes(1);
      expect(dialog.querySelector('[role="alert"]')).not.toBeNull();
    } finally {
      view.unmount();
    }
  });
});
