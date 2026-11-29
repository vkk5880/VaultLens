// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceSync } from '../../src/components/WorkspaceSync';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';
import type { ReviewConflict } from '../../src/core/sync/conflict-review';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type QueueItem = Awaited<ReturnType<LocalWorkspace['syncQueue']>>[number];
type PendingAction = Awaited<ReturnType<LocalWorkspace['pendingSyncActions']>>[number];

function createWorkspaceHarness(options?: {
  syncEnabled?: boolean;
  syncSelected?: boolean;
  normal?: boolean;
  vault?: boolean;
  queue?: QueueItem[];
  actions?: PendingAction[];
}) {
  const listeners = new Set<() => void>();
  const state = {
    syncEnabled: options?.syncEnabled ?? true,
    syncSelected: options?.syncSelected ?? true,
    normal: options?.normal ?? true,
    vault: options?.vault ?? false,
    queue: options?.queue ?? [],
    actions: options?.actions ?? [],
  };

  const retainOutcomes: boolean[] = [];

  const workspace = {
    get syncEnabled() {
      return state.syncEnabled;
    },
    get syncSelected() {
      return state.syncSelected;
    },
    get syncTiers() {
      return { normal: state.normal, vault: state.vault };
    },
    syncSubscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    connectSync: vi.fn(async () => {
      state.syncSelected = true;
      for (const l of listeners) l();
      return 'selected' as const;
    }),
    disconnectSync: vi.fn(async () => {
      state.syncSelected = false;
      state.normal = false;
      state.vault = false;
      for (const l of listeners) l();
    }),
    optInSync: vi.fn(async (tier: 'NORMAL' | 'VAULT', enabled: boolean) => {
      if (tier === 'NORMAL') state.normal = enabled;
      else state.vault = enabled;
      for (const l of listeners) l();
    }),
    setupNormalSync: vi.fn(
      async (
        retain: (material: {
          secret: string;
          namespace: string;
          keyId: string;
          envelope: {
            version: 1;
            namespace: string;
            keyId: string;
            kdf: { version: 1; iterations: number; salt: string };
            wrapped: { iv: string; ciphertext: string };
            canary: { iv: string; ciphertext: string };
          };
        }) => Promise<boolean>,
      ) => {
        const ok = await retain({
          secret: 'SUPER_SECRET_RECOVERY_MATERIAL_32B',
          namespace: 'ns-test-1',
          keyId: 'key-test-1',
          envelope: {
            version: 1,
            namespace: 'ns-test-1',
            keyId: 'key-test-1',
            kdf: { version: 1, iterations: 600000, salt: 'salt-value' },
            wrapped: { iv: 'iv-1', ciphertext: 'CIPHERTEXT_WRAPPED_ENVELOPE' },
            canary: { iv: 'iv-2', ciphertext: 'canary-ct' },
          },
        });
        retainOutcomes.push(ok);
        if (!ok) {
          throw new Error('CANCELLED');
        }
      },
    ),
    stageNormalSync: vi.fn(async () => ({
      receipt: { id: 'rec-1', revision: 2 },
      cleanup: 'cleaned' as const,
    })),
    syncQueue: vi.fn(async () => state.queue),
    pendingSyncActions: vi.fn(async () => state.actions),
    dispatchSync: vi.fn(async () => 'uncertain' as const),
    resolveSyncConflict: vi.fn(
      async (_id: string, _secret: string, review: ReviewConflict) => {
        const controller = new AbortController();
        return review(
          {
            tier: 'NORMAL',
            current: '{"title":"Server secret conflict"}',
            other: '{"title":"Sibling secret conflict"}',
          },
          controller.signal,
        );
      },
    ),
    applyRemoteRevocation: vi.fn(async () => 'complete' as const),
    cleanupRemote: vi.fn(async () => 'complete' as const),
    recoverRemoteSync: vi.fn(async () => ({
      count: 2,
      tombstones: 1,
      next: null,
      complete: true,
    })),
  };

  return {
    state,
    retainOutcomes,
    workspace: workspace as unknown as LocalWorkspace,
    notifyDisconnect: () => {
      state.syncSelected = false;
      state.normal = false;
      state.vault = false;
      for (const l of listeners) l();
    },
  };
}

const sampleNote: NormalRecord = {
  metadata: {
    schemaVersion: 1,
    id: '11111111-1111-4111-8111-111111111111',
    profileId: '22222222-2222-4222-8222-222222222222',
    kind: 'note',
    revision: 3,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    state: 'active',
    origin: 'captured',
    lineage: [],
    policy: {
      version: 1,
      storage: 'NORMAL',
      egress: 'NEVER',
      sync: 'NEVER',
    },
  },
  payload: {
    title: 'Quarterly notes',
    tags: [],
    capturedAt: '2026-01-01T00:00:00.000Z',
    mime: null,
    hash: null,
    fields: { text: 'Private local note' },
  },
};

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

describe('UI-13.06 sync operations and recovery', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('structures WorkspaceSync into 4 operational panels and wipes recovery material on cancel and confirm', async () => {
    const harness = createWorkspaceHarness();
    const view = renderIntoBody(
      createElement(WorkspaceSync, {
        workspace: harness.workspace,
        selected: sampleNote,
      }),
    );

    try {
      const opsSection = view.host.querySelector(
        'section[aria-label="Sync operations"]',
      ) as HTMLElement;
      expect(opsSection).not.toBeNull();
      const panels = opsSection.querySelectorAll('.vl-sync-panel');
      expect(panels).toHaveLength(4);
      expect(opsSection.textContent).toContain('Imported writer keys are never installed');
      expect(opsSection.textContent).toMatch(/outside this service cannot be erased/i);

      const createKeyBtn = Array.from(opsSection.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Create Normal recovery key'),
      ) as HTMLButtonElement;
      expect(createKeyBtn).toBeDefined();

      // Open Retain recovery material UiDialog and cancel
      await act(async () => {
        createKeyBtn.click();
      });

      const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(dialog).not.toBeNull();
      expect(dialog.className).toContain('vl-overlay-dialog');
      expect(dialog.textContent).toContain('Retain recovery material');
      expect(document.body.innerHTML).toContain('SUPER_SECRET_RECOVERY_MATERIAL_32B');
      expect(document.body.innerHTML).toContain('CIPHERTEXT_WRAPPED_ENVELOPE');

      const cancelBtn = Array.from(dialog.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Cancel key creation'),
      ) as HTMLButtonElement;
      expect(cancelBtn).toBeDefined();

      await act(async () => {
        cancelBtn.click();
      });

      expect(harness.retainOutcomes).toEqual([false]);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(document.body.innerHTML).not.toContain('SUPER_SECRET_RECOVERY_MATERIAL_32B');
      expect(document.body.innerHTML).not.toContain('CIPHERTEXT_WRAPPED_ENVELOPE');

      // Reopen and confirm retention -> resolves true and wipes DOM immediately
      await act(async () => {
        createKeyBtn.click();
      });
      const dialog2 = document.body.querySelector('[role="dialog"]') as HTMLElement;
      const confirmBtn = Array.from(dialog2.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('I retained both values'),
      ) as HTMLButtonElement;
      await act(async () => {
        confirmBtn.click();
      });
      expect(harness.retainOutcomes).toEqual([false, true]);
      expect(document.body.querySelector('[role="dialog"]')).toBeNull();
      expect(document.body.innerHTML).not.toContain('SUPER_SECRET_RECOVERY_MATERIAL_32B');
    } finally {
      view.unmount();
    }
  });

  it('renders Check receipt for uncertain items (no auto-replay), disables pending dispatch at attempts >= 5, and clears recovery secrets on cancel/submit', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const harness = createWorkspaceHarness({
      queue: [
        {
          id: 'op-uncertain',
          recordId: 'rec-1',
          tier: 'NORMAL',
          revision: 2,
          state: 'uncertain',
          needsReview: true,
          attempts: 5,
          retryAt: 0,
        },
        {
          id: 'op-exhausted',
          recordId: 'rec-2',
          tier: 'NORMAL',
          revision: 4,
          state: 'pending',
          needsReview: false,
          attempts: 5,
          retryAt: 0,
        },
        {
          id: 'op-ready',
          recordId: 'rec-3',
          tier: 'NORMAL',
          revision: 1,
          state: 'pending',
          needsReview: true,
          attempts: 2,
          retryAt: 0,
        },
      ],
    });

    const view = renderIntoBody(
      createElement(WorkspaceSync, {
        workspace: harness.workspace,
        selected: sampleNote,
      }),
    );

    try {
      const refreshBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Refresh encrypted queue'),
      ) as HTMLButtonElement;

      await act(async () => {
        refreshBtn.click();
      });

      // Zero automatic replay on load/refresh
      expect(harness.workspace.dispatchSync).not.toHaveBeenCalled();

      const cards = Array.from(view.host.querySelectorAll('.vl-sync-queue-card'));
      expect(cards).toHaveLength(3);

      // Card 0: uncertain -> Check receipt enabled even at attempts=5, shows fresh review required pill
      const uncertainCard = cards[0]!;
      expect(uncertainCard.textContent).toContain('fresh review required');
      const checkReceiptBtn = Array.from(uncertainCard.querySelectorAll('button')).find(
        btn => btn.textContent?.includes('Check receipt'),
      ) as HTMLButtonElement;
      expect(checkReceiptBtn).toBeDefined();
      expect(checkReceiptBtn.disabled).toBe(false);

      // Type secret in uncertainCard and submit while confirm returns false -> input cleared immediately
      const uncertainInput = uncertainCard.querySelector(
        'input[name="secret"]',
      ) as HTMLInputElement;
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      act(() => {
        valueSetter?.call(uncertainInput, 'my-temp-recovery-secret');
        uncertainInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      expect(uncertainInput.value).toBe('my-temp-recovery-secret');

      await act(async () => {
        uncertainCard.querySelector('form')?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });
      expect(confirmSpy).toHaveBeenCalled();
      expect(uncertainInput.value).toBe('');
      expect(harness.workspace.dispatchSync).not.toHaveBeenCalled();

      // Card 1: pending with attempts >= 5 -> disabled
      const exhaustedCard = cards[1]!;
      const exhaustedBtn = Array.from(exhaustedCard.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Review and send encrypted revision'),
      ) as HTMLButtonElement;
      expect(exhaustedBtn).toBeDefined();
      expect(exhaustedBtn.disabled).toBe(true);

      // Card 2: pending with attempts < 5 -> enabled
      const readyCard = cards[2]!;
      const readyBtn = Array.from(readyCard.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Review and send encrypted revision'),
      ) as HTMLButtonElement;
      expect(readyBtn).toBeDefined();
      expect(readyBtn.disabled).toBe(false);
    } finally {
      view.unmount();
    }
  });

  it('clears queue, pending actions, and open retention/conflict dialogs immediately on account disconnect', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const harness = createWorkspaceHarness({
      queue: [
        {
          id: 'op-conflict',
          recordId: 'rec-conflict',
          tier: 'NORMAL',
          revision: 3,
          state: 'conflict',
          needsReview: false,
          attempts: 1,
          retryAt: 0,
        },
      ],
      actions: [{ id: 'act-1', kind: 'revoke', tier: 'NORMAL' }],
    });

    const view = renderIntoBody(
      createElement(WorkspaceSync, {
        workspace: harness.workspace,
        selected: sampleNote,
      }),
    );

    try {
      const refreshQueueBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Refresh encrypted queue'),
      ) as HTMLButtonElement;
      const refreshActionsBtn = Array.from(view.host.querySelectorAll('button')).find(
        btn => btn.textContent?.includes('Refresh pending remote actions'),
      ) as HTMLButtonElement;

      await act(async () => {
        refreshQueueBtn.click();
      });
      await act(async () => {
        refreshActionsBtn.click();
      });

      expect(view.host.querySelectorAll('.vl-sync-queue-card')).toHaveLength(1);
      expect(view.host.textContent).toContain('Remote revocation pending');

      // Open conflict review dialog
      const conflictCard = view.host.querySelector('.vl-sync-queue-card')!;
      const secretInput = conflictCard.querySelector(
        'input[name="secret"]',
      ) as HTMLInputElement;
      const valueSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      act(() => {
        valueSetter?.call(secretInput, 'conflict-secret');
        secretInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        conflictCard.querySelector('form')?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });

      expect(document.body.innerHTML).toContain('Server secret conflict');

      // Disconnect account via syncSubscribe -> clears conflict dialog, queue, and actions immediately
      await act(async () => {
        harness.notifyDisconnect();
      });

      expect(view.host.querySelector('section[aria-label="Sync operations"]')).toBeNull();
      expect(document.body.innerHTML).not.toContain('Server secret conflict');
      expect(document.body.innerHTML).not.toContain('Remote revocation pending');
    } finally {
      view.unmount();
    }
  });
});
