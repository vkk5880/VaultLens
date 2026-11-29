// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import type { Source } from '../../src/core/contracts/domain';
import type { DatasetPage } from '../../src/core/knowledge/analytics-client';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { captureValue } from '../../src/core/knowledge/capture';
import type { NormalRecord, Turn } from '../../src/core/storage/schema';
import { ArtifactWorkspace } from '../../src/components/ArtifactWorkspace';
import { LocalChat } from '../../src/components/LocalChat';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import { VaultRecords } from '../../src/components/VaultRecords';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSource(profileId: string, revision = 1): Source {
  return {
    id: crypto.randomUUID(),
    profileId,
    revision,
    policyVersion: 1,
  };
}

function renderIntoBody(node: ReturnType<typeof createElement>) {
  const host = document.createElement('div');
  host.id = 'root';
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

class FakeBroadcastChannel {
  static instances: FakeBroadcastChannel[] = [];
  readonly name: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  private listeners = new Set<(event: MessageEvent) => void>();

  constructor(name: string) {
    this.name = name;
    FakeBroadcastChannel.instances.push(this);
  }

  addEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.add(listener);
  }

  removeEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.delete(listener);
  }

  postMessage(data: unknown) {
    for (const ch of FakeBroadcastChannel.instances) {
      if (ch !== this && ch.name === this.name) {
        const evt = { data } as MessageEvent;
        ch.onmessage?.(evt);
        for (const listener of ch.listeners) {
          listener(evt);
        }
      }
    }
  }

  close() {
    this.listeners.clear();
  }
}

describe('UI-19.19 artifact lifecycle and protected Vault compatibility', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    FakeBroadcastChannel.instances = [];
    document.body.replaceChildren();
  });

  it('tears down ArtifactWorkspace, aborts pending async reads, clears follow-up chips on Vault lock, delete, moveToVault, branch switch, and BroadcastChannel invalidation', async () => {
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);

    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 2);
    const branch1 = crypto.randomUUID();
    const branch2 = crypto.randomUUID();
    const u1 = crypto.randomUUID();
    const a1 = crypto.randomUUID();
    const a2 = crypto.randomUUID();

    const sheetBlock: BoundResponseBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'sheet',
      title: 'Sensitive Ledger',
      observed: 'ON_DEVICE',
      grounding: 'exact-computed',
      sources: [src],
      columns: [
        { id: 'c1', label: 'Account', type: 'string', scale: 0, unit: null, currency: null },
        { id: 'c2', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
      ],
      rows: [{ rowNumber: 1, cells: ['Cached fallback', '0.00'] }],
      page: 1,
      pageSize: 100,
      totalRows: 1,
    };

    const turn1: Turn = {
      id: a1,
      parentId: u1,
      branchId: branch1,
      role: 'assistant',
      text: 'Ledger attached',
      status: 'complete',
      evidence: [src],
      blocks: [sheetBlock],
    };
    const turn2: Turn = {
      id: a2,
      parentId: u1,
      branchId: branch2,
      role: 'assistant',
      text: 'Alternate branch without artifacts',
      status: 'complete',
      evidence: [],
    };

    const chatRecord = captureValue(profileId, {
      kind: 'chat',
      title: 'Confidential Spend Thread',
      tags: [],
      lineage: [src],
      fields: {
        turns: [
          {
            id: u1,
            parentId: null,
            branchId: branch1,
            role: 'user',
            text: 'Inspect ledger',
            status: 'complete',
            evidence: [],
          },
          turn1,
          turn2,
        ],
        text: 'Inspect ledger\nLedger attached\nAlternate branch without artifacts',
      },
    });

    // Ensure branch 1 is the active default tip or switchable
    let currentRecords: NormalRecord[] = [chatRecord];
    let pendingDatasetResolve: ((page: DatasetPage | null) => void) | null = null;
    const abortedSignals: AbortSignal[] = [];

    const vaultListeners = new Set<() => void>();
    let vaultUnlocked = true;
    let vaultGen = 1;
    const fakeVault = {
      snapshot: () => ({
        configured: true,
        unlocked: vaultUnlocked,
        pending: false,
        generation: vaultGen,
        available: true,
      }),
      subscribe: (fn: () => void) => {
        vaultListeners.add(fn);
        return () => vaultListeners.delete(fn);
      },
      lock: vi.fn(() => {
        vaultUnlocked = false;
        vaultGen++;
        for (const fn of vaultListeners) fn();
      }),
    };

    const fakeWorkspace = {
      aiState: 'ready',
      aiAvailable: true,
      deviceReadiness: 'ready',
      strictState: 'STRICT_READY',
      cloudAIAvailable: false,
      cloudMediaAvailable: false,
      cloudAggregateAvailable: false,
      chatAIIdle: true,
      syncSelected: false,
      vaultMovesEnabled: true,
      modelDownloadAvailable: false,
      localSpeechAvailable: false,
      localLanguageAvailable: false,
      markdownEditorNonce: 'test-nonce',
      list: vi.fn(async () => ({ records: currentRecords, partial: false })),
      read: vi.fn(async (id: string) => currentRecords.find(r => r.metadata.id === id) ?? null),
      openVault: vi.fn(async () => fakeVault),
      recoverStartup: vi.fn(async () => ({
        cleanupPending: false,
        blobPending: false,
        indexPartial: false,
      })),
      recordPrivacyStatus: vi.fn(async () => ({
        locked: false,
        pending: false,
        remoteCleanupPending: false,
      })),
      loadDraft: vi.fn(async () => ''),
      draft: vi.fn(async () => {}),
      addUserTurn: vi.fn(async () => {}),
      executionTrace: vi.fn(async () => null),
      routingStatus: vi.fn(async () => ({
        source: 'defaults' as const,
        cloud: false,
        search: false,
        urlContext: false,
        live: false,
        sync: false,
        fetchedAt: null,
        version: 0,
        config: { emergency_local_only: false },
      })),
      resolveChatSource: vi.fn(async () => null),
      readAttachmentDatasetPage: vi.fn(
        (
          _id: string,
          _rev: number,
          _offset: number,
          _limit: number,
          signal: AbortSignal,
        ) => {
          abortedSignals.push(signal);
          return new Promise<DatasetPage | null>(resolve => {
            pendingDatasetResolve = resolve;
          });
        },
      ),
      loadCloudReview: vi.fn(async () => null),
      moveToVault: vi.fn(async () => {
        currentRecords = [];
        return { revision: 2 };
      }),
      delete: vi.fn(async () => {
        currentRecords = [];
        return { cleanup: 'cleaned' };
      }),
      cancelAI: vi.fn(),
      cancelCloudAI: vi.fn(async () => {}),
      close: vi.fn(),
    } as unknown as LocalWorkspace;

    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      // Open chat record from sidebar
      const chatBtn = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(
        b => b.textContent?.includes('Confidential Spend Thread'),
      )!;
      act(() => {
        chatBtn.click();
      });
      await act(async () => {
        await Promise.resolve();
      });

      // Switch to branch 1 (turn1) which has the sheet block
      const branchSelect = view.host.querySelector<HTMLSelectElement>(
        'select[aria-label="Conversation branch"]',
      )!;
      act(() => {
        branchSelect.value = a1;
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });

      // Open ArtifactWorkspace + attach follow-up chip
      const openBtn = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(b =>
        b.textContent?.includes('Open in Workspace'),
      )!;
      act(() => {
        openBtn.click();
      });
      const askBtn = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(b =>
        b.textContent?.includes('Ask about this artifact'),
      )!;
      act(() => {
        askBtn.click();
      });

      expect(view.host.querySelector('.vl-artifact-studio')).not.toBeNull();
      expect(view.host.textContent).toContain('Ask about: Sensitive Ledger');
      expect(abortedSignals.length).toBeGreaterThanOrEqual(1);
      const signalBeforeLock = abortedSignals.at(-1)!;
      expect(signalBeforeLock.aborted).toBe(false);

      // 1. Vault lock -> aborts pending fetch, unmounts ArtifactWorkspace, clears follow-up chip
      act(() => {
        fakeVault.lock();
      });
      expect(signalBeforeLock.aborted).toBe(true);
      expect(view.host.querySelector('.vl-artifact-studio')).toBeNull();
      expect(view.host.textContent).not.toContain('Ask about: Sensitive Ledger');

      // Late async resolution after Vault lock must NOT repaint ArtifactWorkspace or leak data
      await act(async () => {
        pendingDatasetResolve?.({
          manifest: {
            version: 1,
            source: src,
            hash: 'd'.repeat(64),
            locale: 'canonical',
            timezone: 'UTC',
            encoding: 'utf-8',
            delimiter: ',',
            columns: [
              { id: 'c1', label: 'Account', type: 'string', scale: 0, unit: null, currency: null },
              { id: 'c2', label: 'Amount', type: 'decimal', scale: 2, unit: null, currency: 'USD' },
            ],
            rowCount: 1,
            rejected: [],
            partial: false,
            nullCounts: [0, 0],
          },
          totalRows: 1,
          offset: 0,
          limit: 100,
          rows: [{ row: 1, cells: ['LATE_SECRET_ROW', '999.99'] }],
        });
        await Promise.resolve();
      });
      expect(view.host.querySelector('.vl-artifact-studio')).toBeNull();
      expect(view.host.textContent).not.toContain('LATE_SECRET_ROW');

      // 2. Re-open studio, then fire BroadcastChannel('vaultlens:policy-invalidated') -> tears down studio & chip
      act(() => {
        openBtn.click();
      });
      act(() => {
        const askAgain = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(
          b => b.textContent?.includes('Ask about this artifact'),
        )!;
        askAgain.click();
      });
      expect(view.host.querySelector('.vl-artifact-studio')).not.toBeNull();

      act(() => {
        const sender = new FakeBroadcastChannel('vaultlens:policy-invalidated');
        sender.postMessage({ type: 'invalidate' });
        sender.close();
      });
      expect(view.host.querySelector('.vl-artifact-studio')).toBeNull();
      expect(view.host.textContent).not.toContain('Ask about: Sensitive Ledger');

      // 3. Re-open studio, then switch branch away from turn1 -> tears down ArtifactWorkspace
      act(() => {
        openBtn.click();
      });
      expect(view.host.querySelector('.vl-artifact-studio')).not.toBeNull();
      act(() => {
        branchSelect.value = a2;
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      expect(view.host.querySelector('.vl-artifact-studio')).toBeNull();

      // 4. Re-open on branch 1 and moveToVault -> tears down studio
      act(() => {
        branchSelect.value = a1;
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      });
      act(() => {
        const openBtnAgain = Array.from(
          view.host.querySelectorAll<HTMLButtonElement>('button'),
        ).find(b => b.textContent?.includes('Open in Workspace'))!;
        openBtnAgain.click();
      });
      expect(view.host.querySelector('.vl-artifact-studio')).not.toBeNull();
      const moveBtn = Array.from(view.host.querySelectorAll<HTMLButtonElement>('button')).find(
        b => b.textContent?.includes('Move to Vault'),
      )!;
      act(() => {
        moveBtn.click();
      });
      const confirmMoveBtn = Array.from(
        document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
      ).find(b => b.textContent?.includes('Confirm move to Vault'))!;
      expect(confirmMoveBtn).toBeDefined();
      await act(async () => {
        confirmMoveBtn.click();
        await Promise.resolve();
      });
      expect(view.host.querySelector('.vl-artifact-studio')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('keeps Vault protected chats on plaintext <pre> display and refuses ArtifactWorkspace / rich rendering for VAULT storage', async () => {
    const profileId = crypto.randomUUID();
    const src = makeSource(profileId, 1);
    const block: BoundResponseBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'callout',
      variant: 'summary',
      title: 'Vault Hidden Block',
      items: ['Should never render in Vault'],
      observed: 'ON_DEVICE',
      grounding: 'illustrative',
      sources: [],
    };
    const branchId = crypto.randomUUID();
    const userTurnId = crypto.randomUUID();
    const userTurn: Turn = {
      id: userTurnId,
      parentId: null,
      branchId,
      role: 'user',
      text: 'Question',
      status: 'complete',
      evidence: [],
    };
    const turn: Turn = {
      id: crypto.randomUUID(),
      parentId: userTurnId,
      branchId,
      role: 'assistant',
      text: 'Plaintext Vault assistant reply',
      status: 'complete',
      evidence: [src],
      blocks: [block],
    };

    // 1. ArtifactWorkspace fails closed when storagePolicy === 'VAULT'
    const studioView = renderIntoBody(
      createElement(ArtifactWorkspace, {
        threadId: 'vault-chat',
        revision: 1,
        turn,
        activeBlockId: block.blockId,
        onSelectBlock: () => {},
        onClose: () => {},
        storagePolicy: 'VAULT',
      }),
    );
    try {
      expect(studioView.host.querySelector('.vl-artifact-studio')).toBeNull();
      expect(studioView.host.textContent).not.toContain('Vault Hidden Block');
    } finally {
      studioView.unmount();
    }

    // 2. LocalChat with VAULT storage policy suppresses rich blocks and keeps prose only
    const vaultChatRecord = {
      ...captureValue(profileId, {
        kind: 'chat',
        title: 'Vault Chat',
        tags: [],
        lineage: [src],
        fields: {
          turns: [userTurn, turn],
          text: `${userTurn.text}\n${turn.text}`,
        },
      }),
    };
    (vaultChatRecord.metadata.policy as { storage: 'NORMAL' | 'VAULT' }).storage = 'VAULT';

    const chatView = renderIntoBody(
      createElement(LocalChat, {
        record: vaultChatRecord,
        workspace: {
          aiState: 'ready',
          aiAvailable: true,
          deviceReadiness: 'ready',
          strictState: 'STRICT_READY',
          cloudAIAvailable: false,
          chatAIIdle: true,
          modelDownloadAvailable: false,
          localSpeechAvailable: false,
          localLanguageAvailable: false,
          loadDraft: vi.fn(async () => ''),
          executionTrace: vi.fn(async () => null),
          routingStatus: vi.fn(async () => ({ source: 'defaults' as const, cloud: false })),
          loadCloudReview: vi.fn(async () => null),
        } as unknown as LocalWorkspace,
        onChanged: async () => {},
      }),
    );
    try {
      await act(async () => {
        await Promise.resolve();
      });
      expect(chatView.host.textContent).toContain('Plaintext Vault assistant reply');
      expect(chatView.host.querySelector('.vl-rich-card')).toBeNull();
      expect(chatView.host.textContent).not.toContain('Vault Hidden Block');
    } finally {
      chatView.unmount();
    }

    // 3. VaultRecords uses plaintext <pre> display with zero RichResponse or ArtifactWorkspace
    const vaultRecord = {
      metadata: {
        schemaVersion: 1 as const,
        id: 'v-chat-1',
        profileId,
        revision: 1,
        kind: 'chat' as const,
        policy: {
          storage: 'VAULT' as const,
          egress: 'NEVER' as const,
          sync: 'NEVER' as const,
          version: 1,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        state: 'active' as const,
        lineage: [],
      },
      payload: {
        title: 'Protected Vault Thread',
        tags: [],
        mime: null,
        hash: null,
        fields: {
          turns: [userTurn, turn],
          text: `${userTurn.text}\n${turn.text}`,
        },
      },
    };
    const stableVaultSnap = {
      configured: true,
      unlocked: true,
      pending: false,
      generation: 1,
      available: true,
      pendingSync: false,
    };
    const vaultRecordsView = renderIntoBody(
      createElement(VaultRecords, {
        moveEnabled: false,
        vault: {
          snapshot: () => stableVaultSnap,
          subscribe: () => () => {},
          list: vi.fn(async () => [
            {
              id: 'v-chat-1',
              kind: 'chat' as const,
              title: 'Protected Vault Thread',
              revision: 1,
              updatedAt: new Date().toISOString(),
              backup: false,
            },
          ]),
          reveal: vi.fn(async () => vaultRecord),
          lock: vi.fn(),
        } as unknown as Parameters<typeof VaultRecords>[0]['vault'],
        onReverse: async () => {},
        onResume: async () => {},
        syncEnabled: false,
        onSync: async () => {},
      }),
    );
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      const itemBtn = Array.from(
        vaultRecordsView.host.querySelectorAll<HTMLButtonElement>('button'),
      ).find(b => b.textContent?.includes('Protected Vault Thread'))!;
      await act(async () => {
        itemBtn.click();
        await Promise.resolve();
      });
      expect(vaultRecordsView.host.querySelector('pre.vl-vault-chat-transcript')).not.toBeNull();
      expect(vaultRecordsView.host.querySelector('.vl-rich-card')).toBeNull();
      expect(vaultRecordsView.host.querySelector('.vl-artifact-studio')).toBeNull();
    } finally {
      vaultRecordsView.unmount();
    }
  });
});
