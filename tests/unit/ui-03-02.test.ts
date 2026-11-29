// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';
import type { LocalSearchView } from '../../src/components/LocalSearchResults';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRecord(
  id: string,
  kind: NormalRecord['metadata']['kind'],
  title: string,
  mime: string | null = null,
): NormalRecord {
  const fields =
    kind === 'chat'
      ? { text: '', turns: [] }
      : kind === 'dataset'
        ? { text: 'rows', attachmentId: 'att-1', rows: 3 }
        : kind === 'document'
          ? { text: 'doc text', attachmentIds: ['att-1'] }
          : { text: 'note body' };

  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind,
      revision: 1,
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
      title,
      tags: [],
      capturedAt: '2026-11-29T09:00:00.000Z',
      mime,
      hash: null,
      fields,
    },
  } as NormalRecord;
}

function createFakeWorkspace(overrides: Partial<Record<string, unknown>> = {}): LocalWorkspace {
  const vaultSnap = { configured: false, unlocked: false, pending: false, generation: 0 };
  const base = {
    strictState: 'STRICT_READY',
    aiState: 'unavailable',
    aiAvailable: false,
    deviceReadiness: 'unsupported',
    cloudAIAvailable: false,
    chatAIIdle: true,
    modelDownloadAvailable: false,
    vaultMovesEnabled: false,
    syncEnabled: false,
    syncSelected: false,
    syncTiers: { normal: false, vault: false },
    configRefreshAvailable: false,
    attachmentAvailable: () => false,
    attachmentPlannerAvailable: false,
    list: vi.fn(async () => ({ records: [], partial: false })),
    read: vi.fn(async () => null),
    search: vi.fn(async () => ({
      status: 'no-match',
      results: [],
      policyEpoch: 1,
      snippetsTruncated: false,
      nextCursor: null,
      conflictingFacts: [],
      engine: 'minisearch',
    })),
    recoverStartup: vi.fn(async () => ({
      cleanupPending: false,
      blobPending: false,
      indexPartial: false,
    })),
    recordPrivacyStatus: vi.fn(async () => ({
      locked: true,
      pending: false,
      remoteCleanupPending: false,
    })),
    routingStatus: vi.fn(async () => ({
      source: 'default',
      cloud: false,
      fetchedAt: null,
      config: { emergency_local_only: false },
    })),
    privacyActivity: vi.fn(async () => []),
    executionTrace: vi.fn(async () => null),
    loadDraft: vi.fn(async () => ''),
    listCloudDrafts: vi.fn(async () => []),
    syncSubscribe: vi.fn(() => () => {}),
    storageActivity: vi.fn(async () => ({ pendingWrites: 0, pendingBlobs: 0, pendingDeletes: 0 })),
    openVault: vi.fn(async () => ({
      subscribe: () => () => {},
      snapshot: () => vaultSnap,
      unlock: vi.fn(),
      lock: vi.fn(),
    })),
    close: vi.fn(),
    cancelAI: vi.fn(),
    cancelCloudAI: vi.fn(async () => {}),
    ...overrides,
  };
  return base as unknown as LocalWorkspace;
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
    unmount: () => {
      act(() => {
        root.unmount();
      });
      host.remove();
    },
  };
}

describe('UI-03.02 workspace navigation and selection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
    window.history.replaceState(null, '', '/');
  });

  it('defaults to chats, mounts only the active view across all 6 sections with aria-current="page", and opens LocalWorkspace once', async () => {
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        estimate: async () => ({ usage: 0, quota: 1024 }),
        persisted: async () => false,
      },
    });
    const fakeWorkspace = createFakeWorkspace();
    const openSpy = vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(openSpy).toHaveBeenCalledTimes(1);

      const sidebar = view.host.querySelector('aside[aria-label="Workspace navigation"]');
      const nav = view.host.querySelector('nav[aria-label="Workspace sections"]');
      expect(sidebar).not.toBeNull();
      expect(nav).not.toBeNull();
      const buttons = [
        ...Array.from(nav!.querySelectorAll<HTMLButtonElement>('button')).filter(
          b => b.getAttribute('aria-label') !== 'Search',
        ),
        ...Array.from(
          sidebar!.querySelectorAll<HTMLButtonElement>(
            '.vl-shell__sidebar-footer button',
          ),
        ),
      ];
      expect(buttons.map(b => b.textContent?.trim())).toEqual([
        'Chats',
        'Knowledge',
        'Vault',
        'Notes',
        'Analytics',
        'Settings',
      ]);

      // Default view is Chats
      expect(buttons[0]!.getAttribute('aria-current')).toBe('page');
      expect(view.host.querySelector('[aria-label="Chat history"]')).not.toBeNull();
      expect(view.host.querySelector('form[aria-label="Capture knowledge"]')).toBeNull();
      expect(view.host.querySelector('[aria-label="Vault"]')).toBeNull();
      expect(view.host.querySelector('[aria-label="Privacy and appearance settings"]')).toBeNull();

      // Switch through Knowledge, Vault, Notes, Analytics, Settings, and back to Chats
      const expectedChecks: Array<[string, () => Element | null]> = [
        ['Knowledge', () => view.host.querySelector('form[aria-label="Capture knowledge"]')],
        ['Vault', () => view.host.querySelector('[aria-label="Vault"]')],
        ['Notes', () => view.host.querySelector('[aria-label="Notes workspace"]')],
        ['Analytics', () => view.host.querySelector('[aria-label="Analytics workspace"]')],
        ['Settings', () => view.host.querySelector('[aria-label="Privacy and appearance settings"]')],
        ['Chats', () => view.host.querySelector('[aria-label="Chat history"]')],
      ];

      for (const [label, findMarker] of expectedChecks) {
        const targetBtn = buttons.find(b => b.textContent?.trim() === label)!;
        await act(async () => {
          targetBtn.click();
          await Promise.resolve();
        });
        expect(targetBtn.getAttribute('aria-current')).toBe('page');
        for (const other of buttons) {
          if (other !== targetBtn) {
            expect(other.getAttribute('aria-current')).toBeNull();
          }
        }
        expect(findMarker()).not.toBeNull();
      }

      expect(openSpy).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('routes record selection to the matching workspace section, clears transient search/detail on section switch, and never writes IDs or titles to window.location', async () => {
    const chatRec = makeRecord('11111111-1111-4111-8111-111111111111', 'chat', 'Confidential Chat Alpha');
    const noteRec = makeRecord('22222222-2222-4222-8222-222222222222', 'note', 'Private Memo Beta');
    const csvDocRec = makeRecord('33333333-3333-4333-8333-333333333333', 'document', 'Q4 Ledger CSV', 'text/csv');
    const factDocRec = makeRecord('44444444-4444-4444-8444-444444444444', 'document', 'Architecture PDF', 'application/pdf');
    const datasetRec = makeRecord('55555555-5555-4555-8555-555555555555', 'dataset', 'Revenue Dataset');

    const fakeWorkspace = createFakeWorkspace({
      list: vi.fn(async () => ({
        records: [chatRec, noteRec, csvDocRec, factDocRec, datasetRec],
        partial: false,
      })),
    });
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));

    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const navButtons = () =>
        Array.from(view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'));

      // Select chat from ChatSidebar
      const chatBtn = Array.from(view.host.querySelectorAll('[aria-label="Chat history"] button')).find(
        b => b.textContent?.includes('Confidential Chat Alpha'),
      ) as HTMLButtonElement;
      await act(async () => {
        chatBtn.click();
      });
      expect(view.host.querySelector('[aria-label="Local chat history"]')).not.toBeNull();
      expect(navButtons().find(b => b.textContent?.trim() === 'Chats')?.getAttribute('aria-current')).toBe('page');

      // Switch to Knowledge -> clears chat selection & never leaks ID/title into URL
      await act(async () => {
        (navButtons().find(b => b.textContent?.trim() === 'Knowledge') as HTMLButtonElement).click();
      });
      expect(view.host.querySelector('[aria-label="Local chat history"]')).toBeNull();
      expect(window.location.href).not.toContain('11111111-1111-4111-8111-111111111111');
      expect(window.location.href).not.toContain('Confidential');

      // Selecting a note record in Knowledge routes automatically to Notes
      const noteRowBtn = Array.from(view.host.querySelectorAll('main button')).find(b =>
        b.textContent?.includes('Private Memo Beta'),
      ) as HTMLButtonElement;
      await act(async () => {
        noteRowBtn.click();
      });
      expect(navButtons().find(b => b.textContent?.trim() === 'Notes')?.getAttribute('aria-current')).toBe('page');
      expect(view.host.textContent).toContain('Private Memo Beta');
      expect(window.location.href).not.toContain('22222222-2222-4222-8222-222222222222');
      expect(window.location.href).not.toContain('Private Memo Beta');

      // Selecting a dataset record routes to Analytics
      await act(async () => {
        (navButtons().find(b => b.textContent?.trim() === 'Knowledge') as HTMLButtonElement).click();
      });
      const datasetRowBtn = Array.from(view.host.querySelectorAll('main button')).find(b =>
        b.textContent?.includes('Revenue Dataset'),
      ) as HTMLButtonElement;
      await act(async () => {
        datasetRowBtn.click();
      });
      expect(navButtons().find(b => b.textContent?.trim() === 'Analytics')?.getAttribute('aria-current')).toBe('page');

      // Selecting a CSV document while in Analytics stays in Analytics
      await act(async () => {
        (navButtons().find(b => b.textContent?.trim() === 'Analytics') as HTMLButtonElement).click();
      });
      const csvRowBtn = Array.from(view.host.querySelectorAll('[aria-label="Analytics workspace"] button')).find(b =>
        b.textContent?.includes('Q4 Ledger CSV'),
      ) as HTMLButtonElement;
      await act(async () => {
        csvRowBtn.click();
      });
      expect(navButtons().find(b => b.textContent?.trim() === 'Analytics')?.getAttribute('aria-current')).toBe('page');
      expect(view.host.textContent).toContain('Q4 Ledger CSV');

      // Selecting a non-CSV document from Knowledge routes to Knowledge
      await act(async () => {
        (navButtons().find(b => b.textContent?.trim() === 'Knowledge') as HTMLButtonElement).click();
      });
      const pdfRowBtn = Array.from(view.host.querySelectorAll('main button')).find(b =>
        b.textContent?.includes('Architecture PDF'),
      ) as HTMLButtonElement;
      await act(async () => {
        pdfRowBtn.click();
      });
      expect(navButtons().find(b => b.textContent?.trim() === 'Knowledge')?.getAttribute('aria-current')).toBe('page');
      expect(window.location.href).not.toContain('44444444-4444-4444-8444-444444444444');
    } finally {
      view.unmount();
    }
  });

  it('ignores late superseded list() and search() promises', async () => {
    let resolveList1!: (val: { records: NormalRecord[]; partial: boolean }) => void;
    let resolveSearch1!: (val: LocalSearchView) => void;
    const staleRecord = makeRecord('stale-id', 'note', 'Stale List Record');
    const freshRecord = makeRecord('fresh-id', 'note', 'Fresh List Record');

    let listCount = 0;
    const fakeWorkspace = createFakeWorkspace({
      list: vi.fn(() => {
        listCount += 1;
        if (listCount === 1) {
          return new Promise<{ records: NormalRecord[]; partial: boolean }>(r => {
            resolveList1 = r;
          });
        }
        return Promise.resolve({ records: [freshRecord], partial: false });
      }),
      search: vi.fn(
        () =>
          new Promise<LocalSearchView>(r => {
            resolveSearch1 = r;
          }),
      ),
    });
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));

    try {
      await act(async () => {
        await Promise.resolve();
      });

      // Switch to Knowledge and trigger a search (superseding list1? wait: let's trigger Reset filters to start list2 while list1 is pending)
      const knowledgeBtn = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Knowledge') as HTMLButtonElement;
      await act(async () => {
        knowledgeBtn.click();
      });

      const resetBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Reset filters',
      ) as HTMLButtonElement;
      await act(async () => {
        resetBtn.click();
        await Promise.resolve();
      });

      // Now list2 resolved with freshRecord; resolve list1 late with staleRecord
      await act(async () => {
        resolveList1({ records: [staleRecord], partial: false });
        await Promise.resolve();
      });
      expect(view.host.textContent).toContain('Fresh List Record');
      expect(view.host.textContent).not.toContain('Stale List Record');

      // Start search1, then switch section before search1 resolves -> late search1 must be ignored
      const searchBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Search',
      ) as HTMLButtonElement;
      await act(async () => {
        searchBtn.click();
      });

      const notesBtn = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Notes') as HTMLButtonElement;
      await act(async () => {
        notesBtn.click();
      });

      await act(async () => {
        resolveSearch1({
          status: 'ready',
          results: [
            {
              id: '00000000-0000-4000-8000-000000000099',
              kind: 'note',
              title: 'Late Search Hit Title',
              text: 'Late snippet',
              revision: 1,
              policyVersion: 1,
              score: 1,
            },
          ],
          policyEpoch: 1,
          snippetsTruncated: false,
          nextCursor: null,
          conflictingFacts: [],
          engine: 'minisearch',
        });
        await Promise.resolve();
      });

      // Switch back to Knowledge: late search result must NOT have been stored
      await act(async () => {
        knowledgeBtn.click();
      });
      expect(view.host.textContent).not.toContain('Late Search Hit Title');
    } finally {
      view.unmount();
    }
  });
});
