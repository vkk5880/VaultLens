// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SyncAccount } from '../../src/components/SyncAccount';
import { SyncSettings } from '../../src/components/SyncSettings';
import { WorkspaceSync } from '../../src/components/WorkspaceSync';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { normalRecord, type NormalRecord } from '../../src/core/storage/schema';
import { chooseConflictRevision, type ReviewConflict } from '../../src/core/sync/conflict-review';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type QueueItem = Awaited<ReturnType<LocalWorkspace['syncQueue']>>[number];
type PendingAction = Awaited<ReturnType<LocalWorkspace['pendingSyncActions']>>[number];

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

function makeNote(
  id = '11111111-1111-4111-8111-111111111111',
  profileId = '22222222-2222-4222-8222-222222222222',
  title = 'Field study note',
  syncPolicy: 'NEVER' | 'CIPHERTEXT_OPT_IN' = 'CIPHERTEXT_OPT_IN',
): NormalRecord {
  return normalRecord.parse({
    metadata: {
      schemaVersion: 1,
      id,
      profileId,
      kind: 'note',
      revision: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      state: 'active',
      origin: 'captured',
      lineage: [],
      policy: {
        version: 1,
        storage: 'NORMAL',
        egress: syncPolicy === 'CIPHERTEXT_OPT_IN' ? 'CIPHERTEXT_ONLY' : 'NEVER',
        sync: syncPolicy,
      },
    },
    payload: {
      title,
      tags: ['research'],
      capturedAt: '2026-01-01T00:00:00.000Z',
      mime: null,
      hash: null,
      fields: { text: `Body for ${title}` },
    },
  });
}

describe('rw-10 real encrypted Firestore sync rules, engine & UI workflow', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.head.replaceChildren();
    document.body.replaceChildren();
  });

  it('activates syncEnabled() in firestore.rules while preserving strict owner/Google/schema/receipt invariants and composite index', () => {
    const rules = readFileSync(resolve('firestore.rules'), 'utf8');
    expect(rules).toContain('function syncEnabled() { return true; }');
    expect(rules).not.toContain('function syncEnabled() { return false; }');
    expect(rules).toContain("request.auth.token.firebase.sign_in_provider != 'anonymous'");
    expect(rules).toContain("'google.com' in request.auth.token.firebase.identities");
    expect(rules).toContain('request.auth.uid == uid');
    expect(rules).toContain("companion(uid,request.resource.data,'applied')");
    expect(rules).toContain("companion(uid,request.resource.data,'conflict')");

    const indexes = JSON.parse(readFileSync(resolve('firestore.indexes.json'), 'utf8')) as {
      indexes: Array<{
        collectionGroup: string;
        fields: Array<{ fieldPath: string; order: string }>;
      }>;
      fieldOverrides: Array<{ collectionGroup: string; fieldPath: string; indexes: unknown[] }>;
    };
    expect(indexes.indexes).toContainEqual({
      collectionGroup: 'records',
      queryScope: 'COLLECTION',
      fields: [
        { fieldPath: 'tier', order: 'ASCENDING' },
        { fieldPath: 'namespace', order: 'ASCENDING' },
      ],
    });
    expect(indexes.fieldOverrides).toHaveLength(6);
  });

  it('normalizes manual conflict merges omitting boilerplate capturedAt/mime/hash while rejecting empty or polluted payloads', () => {
    const local = makeNote();
    const server = makeNote(local.metadata.id, local.metadata.profileId, 'Server revision');
    const sibling = makeNote(local.metadata.id, local.metadata.profileId, 'Local conflicting');

    const merged = chooseConflictRevision(local, server, sibling, {
      kind: 'manual',
      payload: {
        title: 'User merged title',
        tags: ['merged'],
        fields: { text: 'Combined verified content' },
      },
    });
    expect(merged.metadata.revision).toBe(2);
    expect(merged.payload.title).toBe('User merged title');
    expect(merged.payload.capturedAt).toBe(local.payload.capturedAt);
    expect(merged.payload.mime).toBeNull();
    expect(merged.payload.hash).toBeNull();

    expect(() => chooseConflictRevision(local, server, sibling, { kind: 'manual', payload: {} })).toThrow();
    expect(() =>
      chooseConflictRevision(local, server, sibling, {
        kind: 'manual',
        payload: {
          title: 'Bad',
          fields: { text: 'ok' },
          unexpectedField: 'polluted',
        },
      }),
    ).toThrow();
  });

  it('shows Sign in required in SyncSettings when releaseVerified is true while signed out, and displays accountLabel when connected', () => {
    const view = renderIntoBody(
      createElement(
        'div',
        null,
        createElement(SyncAccount, {
          enabled: true,
          selected: true,
          pending: false,
          outcome: 'selected',
          accountLabel: 'alex@example.com',
          onSelect: async () => {},
          onDisconnect: async () => {},
        }),
        createElement(SyncSettings, {
          releaseVerified: true,
          accountConnected: false,
          normal: false,
          vault: false,
          busy: false,
          onChange: () => {},
        }),
      ),
    );

    try {
      expect(view.host.textContent).toContain('Signed in as alex@example.com');
      const syncSection = view.host.querySelector(
        'section[aria-label="Encrypted sync"]',
      ) as HTMLElement;
      expect(syncSection.textContent).toContain('Sign in required');
      expect(syncSection.textContent).toContain(
        'Connect your Google account above to configure Normal and Vault encrypted sync tiers.',
      );
      const checkboxes = Array.from(
        syncSection.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
      );
      expect(checkboxes.every(cb => cb.disabled)).toBe(true);
    } finally {
      view.unmount();
    }
  });

  it('drives Google sign-in -> tier opt-in -> local record picker -> Sync now batch dispatch -> conflict review & actionable error guidance', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const listeners = new Set<() => void>();
    const localNote = makeNote(
      '33333333-3333-4333-8333-333333333333',
      '22222222-2222-4222-8222-222222222222',
      'Sprint roadmap',
      'NEVER',
    );

    const state = {
      syncEnabled: true,
      syncSelected: false,
      normal: false,
      vault: false,
      queue: [] as QueueItem[],
      actions: [] as PendingAction[],
    };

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
      syncSubscribe: (fn: () => void) => {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      connectSync: vi.fn(async () => {
        state.syncSelected = true;
        for (const fn of listeners) fn();
        return 'selected' as const;
      }),
      disconnectSync: vi.fn(async () => {
        state.syncSelected = false;
        state.normal = false;
        state.vault = false;
        for (const fn of listeners) fn();
      }),
      optInSync: vi.fn(async (tier: 'NORMAL' | 'VAULT', enabled: boolean) => {
        if (tier === 'NORMAL') state.normal = enabled;
        else state.vault = enabled;
        for (const fn of listeners) fn();
      }),
      setupNormalSync: vi.fn(async () => {
        throw new Error('RECOVERY_REQUIRED');
      }),
      list: vi.fn(async () => ({ records: [localNote], partial: false })),
      stageNormalSync: vi.fn(async () => {
        state.queue = [
          {
            id: 'op-normal-1',
            recordId: localNote.metadata.id,
            tier: 'NORMAL',
            revision: 2,
            state: 'pending',
            needsReview: false,
            attempts: 0,
            retryAt: 0,
          },
          {
            id: 'op-vault-1',
            recordId: '44444444-4444-4444-8444-444444444444',
            tier: 'VAULT',
            revision: 1,
            state: 'pending',
            needsReview: false,
            attempts: 0,
            retryAt: 0,
          },
        ];
        return { receipt: { id: localNote.metadata.id, revision: 2 }, cleanup: 'cleaned' as const };
      }),
      syncQueue: vi.fn(async () => state.queue),
      pendingSyncActions: vi.fn(async () => state.actions),
      dispatchSync: vi.fn(async (id: string, _confirmed: boolean, secret: string) => {
        if (id === 'op-normal-1') {
          expect(secret).toBe('NORMAL_BATCH_SECRET');
          state.queue = state.queue.map(item =>
            item.id === id ? { ...item, state: 'confirmed', attempts: 1 } : item,
          );
          return 'confirmed' as const;
        }
        state.queue = state.queue.map(item =>
          item.id === id ? { ...item, state: 'conflict', attempts: 1 } : item,
        );
        return 'conflict' as const;
      }),
      resolveSyncConflict: vi.fn(
        async (_id: string, _secret: string, review: ReviewConflict) => {
          const choice = await review(
            {
              tier: 'VAULT',
              current: JSON.stringify({
                title: 'Vault server note',
                fields: { text: 'Server side text' },
              }),
              other: JSON.stringify({
                title: 'Vault local note',
                fields: { text: 'Local side text' },
              }),
            },
            new AbortController().signal,
          );
          expect(choice).toEqual({ kind: 'current' });
          state.queue = state.queue.map(item =>
            item.id === 'op-vault-1' ? { ...item, state: 'resolved' } : item,
          );
          return {
            profileId: localNote.metadata.profileId,
            operationId: 'op-resolved',
            id: '44444444-4444-4444-8444-444444444444',
            revision: 2,
            policyEpoch: 3,
            digest: 'a'.repeat(64),
          };
        },
      ),
      applyRemoteRevocation: vi.fn(async () => 'complete' as const),
      cleanupRemote: vi.fn(async () => 'complete' as const),
      recoverRemoteSync: vi.fn(async () => ({
        count: 1,
        tombstones: 0,
        next: null,
        complete: true,
      })),
    };

    const view = renderIntoBody(
      createElement(WorkspaceSync, {
        workspace: workspace as unknown as LocalWorkspace,
        selected: null,
      }),
    );

    try {
      // 1. Connect Google account
      const selectBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Select Google account'),
      ) as HTMLButtonElement;
      expect(selectBtn.disabled).toBe(false);
      await act(async () => {
        selectBtn.click();
      });
      expect(workspace.connectSync).toHaveBeenCalledWith(true);

      // Verify exact 4 operational panels preserved
      const opsSection = view.host.querySelector(
        'section[aria-label="Sync operations"]',
      ) as HTMLElement;
      expect(opsSection).not.toBeNull();
      expect(opsSection.querySelectorAll('.vl-sync-panel')).toHaveLength(4);

      // 2. Enable Normal and Vault tiers independently
      const checkboxes = Array.from(
        view.host.querySelectorAll<HTMLInputElement>(
          'section[aria-label="Encrypted sync"] input[type="checkbox"]',
        ),
      );
      await act(async () => {
        checkboxes[0]!.click();
      });
      expect(state.normal).toBe(true);
      expect(state.vault).toBe(false);

      await act(async () => {
        checkboxes[1]!.click();
      });
      expect(state.vault).toBe(true);

      // 3. Actionable error when remote key already exists (RECOVERY_REQUIRED)
      const createKeyBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Create Normal recovery key'),
      ) as HTMLButtonElement;
      await act(async () => {
        createKeyBtn.click();
      });
      expect(view.host.textContent).toContain('Use Read-only remote recovery below');

      // 4. Load local Normal records directly in Account & sync and stage
      const loadLocalBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Load local Normal records'),
      ) as HTMLButtonElement;
      await act(async () => {
        loadLocalBtn.click();
      });
      expect(view.host.textContent).toContain('Sprint roadmap');

      const stageInput = view.host.querySelector(
        'input[name="secret"]',
      ) as HTMLInputElement;
      const inputSetter = Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set;
      act(() => {
        inputSetter?.call(stageInput, 'STAGE_SECRET_VALUE');
        stageInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        stageInput.closest('form')?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });
      expect(workspace.stageNormalSync).toHaveBeenCalledTimes(1);

      // 5. Trigger Sync now -> opens Authorize Normal encrypted sync dialog -> dispatches both items
      const syncNowBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.trim() === 'Sync now',
      ) as HTMLButtonElement;
      expect(syncNowBtn.disabled).toBe(false);
      await act(async () => {
        syncNowBtn.click();
      });

      const syncDialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(syncDialog).not.toBeNull();
      expect(syncDialog.textContent).toContain('Authorize Normal encrypted sync');

      const batchSecretInput = syncDialog.querySelector(
        'input[name="syncNowSecret"]',
      ) as HTMLInputElement;
      act(() => {
        inputSetter?.call(batchSecretInput, 'NORMAL_BATCH_SECRET');
        batchSecretInput.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await act(async () => {
        syncDialog.querySelector('form')?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });

      expect(document.body.innerHTML).not.toContain('NORMAL_BATCH_SECRET');
      expect(workspace.dispatchSync).toHaveBeenCalledTimes(2);
      expect(view.host.textContent).toContain('Sync complete');
      expect(view.host.textContent).toContain('1 synced');
      expect(view.host.textContent).toContain('1 conflict');

      // 6. Review Vault conflict via SyncConflictReview with readable payload summaries
      const reviewConflictBtn = Array.from(view.host.querySelectorAll('button')).find(btn =>
        btn.textContent?.includes('Review encrypted conflict'),
      ) as HTMLButtonElement;
      await act(async () => {
        reviewConflictBtn.closest('form')?.dispatchEvent(
          new Event('submit', { bubbles: true, cancelable: true }),
        );
      });

      const conflictDialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
      expect(conflictDialog).not.toBeNull();
      expect(conflictDialog.textContent).toContain('Vault server note');
      expect(conflictDialog.textContent).toContain('Vault local note');

      const chooseServerBtn = Array.from(conflictDialog.querySelectorAll('button')).find(
        btn => btn.textContent?.includes('Use current server revision'),
      ) as HTMLButtonElement;
      await act(async () => {
        chooseServerBtn.click();
      });
      expect(workspace.resolveSyncConflict).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });
});
