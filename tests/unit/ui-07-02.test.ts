// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalKnowledge } from '../../src/components/LocalKnowledge';
import {
  LocalSearchResults,
  matchesSearchRevision,
  type LocalSearchHit,
  type LocalSearchView,
} from '../../src/components/LocalSearchResults';
import { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import type { NormalRecord } from '../../src/core/storage/schema';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRecord(
  id: string,
  kind: NormalRecord['metadata']['kind'],
  title: string,
  options: {
    revision?: number;
    egress?: NormalRecord['metadata']['policy']['egress'];
    tags?: string[];
    text?: string;
  } = {},
): NormalRecord {
  return {
    metadata: {
      schemaVersion: 1,
      id,
      profileId: '00000000-0000-4000-8000-000000000001',
      kind,
      revision: options.revision ?? 1,
      policy: {
        storage: 'NORMAL',
        egress: options.egress ?? 'NEVER',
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
      tags: options.tags ?? [],
      capturedAt: '2026-11-29T09:00:00.000Z',
      mime: null,
      hash: null,
      fields:
        kind === 'chat'
          ? { text: '', turns: [] }
          : kind === 'fact'
            ? { text: options.text ?? 'Fact text', subject: 'A', predicate: 'B', value: 'C' }
            : { text: options.text ?? 'Record body content' },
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

describe('UI-07.02 record list and search results', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('renders partial, snippetsTruncated, conflictingFacts, nextCursor, and no-match banners/empty states cleanly', () => {
    const rec = makeRecord('11111111-1111-4111-8111-111111111111', 'fact', '', {
      revision: 3,
      egress: 'CIPHERTEXT_ONLY',
      tags: ['finance', 'q4'],
    });
    const hit: LocalSearchHit = {
      id: rec.metadata.id,
      kind: 'fact',
      revision: 3,
      policyVersion: 1,
      title: '',
      text: 'Long excerpt text',
      score: 1,
    };
    const partialView: LocalSearchView = {
      status: 'partial',
      results: [hit],
      policyEpoch: 1,
      snippetsTruncated: true,
      nextCursor: { epoch: 1, scope: 'a'.repeat(64), id: rec.metadata.id },
      conflictingFacts: [['Vendor X', 'invoiceTotal']],
      engine: 'sqlite-fts5',
    };

    const view = renderIntoBody(
      createElement(LocalSearchResults, {
        view: partialView,
        selectedId: rec.metadata.id,
        records: [rec],
        onOpen: vi.fn(),
      }),
    );

    try {
      expect(view.host.textContent).toContain('SQLite full-text search');
      expect(view.host.querySelector('.vl-banner--warning')?.textContent).toContain('partial');
      expect(view.host.querySelector('[role="status"]')?.textContent).toContain('partial');
      expect(view.host.textContent).toContain('Some excerpts are shortened.');
      expect(view.host.querySelector('[aria-label="Potential fact conflicts"]')?.textContent).toContain(
        'Vendor X · invoiceTotal',
      );
      expect(view.host.textContent).toContain('More results exist');
      expect(view.host.textContent).toContain('Untitled');
      expect(view.host.textContent).toContain('Revision 3');
      expect(view.host.textContent).toContain('Encrypted transfer only');
      expect(view.host.querySelector('.vl-selected')).not.toBeNull();
      expect(view.host.querySelector('img,[src],[href]')).toBeNull();
    } finally {
      view.unmount();
    }

    const noMatchView: LocalSearchView = {
      status: 'no-match',
      results: [],
      policyEpoch: 1,
      snippetsTruncated: false,
      nextCursor: null,
      conflictingFacts: [],
      engine: 'minisearch',
    };

    const emptyView = renderIntoBody(
      createElement(LocalSearchResults, {
        view: noMatchView,
        onOpen: vi.fn(),
      }),
    );

    try {
      expect(emptyView.host.textContent).toContain('Local lexical search');
      expect(emptyView.host.querySelector('.vl-empty')).not.toBeNull();
      expect(emptyView.host.textContent).toContain('No matching records.');
    } finally {
      emptyView.unmount();
    }
  });

  it('fails closed on stale/mismatched revisions via matchesSearchRevision and openSearchHit', async () => {
    const rec = makeRecord('11111111-1111-4111-8111-111111111111', 'note', 'Quarterly Plan', {
      revision: 2,
    });
    const staleHit: LocalSearchHit = {
      id: rec.metadata.id,
      kind: 'note',
      revision: 1,
      policyVersion: 1,
      title: 'Quarterly Plan',
      text: 'Old snippet',
      score: 1,
    };

    expect(matchesSearchRevision(staleHit, rec)).toBe(false);

    const fakeWorkspace = createFakeWorkspace({
      list: vi.fn(async () => ({ records: [rec], partial: false })),
      search: vi.fn(async () => ({
        status: 'ready',
        results: [staleHit],
        policyEpoch: 1,
        snippetsTruncated: false,
        nextCursor: null,
        conflictingFacts: [],
        engine: 'minisearch',
      })),
      read: vi.fn(async () => rec),
    });
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const knowledgeNav = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Knowledge') as HTMLButtonElement;
      await act(async () => {
        knowledgeNav.click();
      });

      const searchBtn = Array.from(view.host.querySelectorAll('button')).find(
        b => b.textContent?.trim() === 'Search',
      ) as HTMLButtonElement;
      await act(async () => {
        searchBtn.click();
        await Promise.resolve();
      });

      const hitBtn = Array.from(
        view.host.querySelectorAll('[aria-label="Local search results"] button'),
      ).find(b => b.textContent?.includes('Quarterly Plan')) as HTMLButtonElement;
      expect(hitBtn).not.toBeUndefined();

      await act(async () => {
        hitBtn.click();
        await Promise.resolve();
      });

      expect(view.host.querySelector('[role="status"]')?.textContent).toContain('Record changed');
      expect(view.host.querySelector('[aria-label="Selected record actions"]')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('filters Notes view strictly to note records with New note shortcut and shows honest bounded list status without fake totals', async () => {
    const noteRec = makeRecord('11111111-1111-4111-8111-111111111111', 'note', 'Meeting Note', {
      tags: ['work'],
      egress: 'NEVER',
    });
    const factRec = makeRecord('22222222-2222-4222-8222-222222222222', 'fact', 'Hidden Fact Alpha');
    const chatRec = makeRecord('33333333-3333-4333-8333-333333333333', 'chat', 'Side Chat');

    const fakeWorkspace = createFakeWorkspace({
      list: vi.fn(async () => ({
        records: [noteRec, factRec, chatRec],
        partial: true,
      })),
    });
    vi.spyOn(LocalWorkspace, 'open').mockResolvedValue(fakeWorkspace);

    const view = renderIntoBody(createElement(LocalKnowledge));
    try {
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // Bounded list status without fake totals
      expect(view.host.querySelector('[role="status"]')?.textContent).toContain('bounded subset');
      expect(view.host.textContent).not.toMatch(/of \d+ total/i);

      // Knowledge browse list renders scannable .vl-card rows with policy & revision
      const knowledgeNav = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Knowledge') as HTMLButtonElement;
      await act(async () => {
        knowledgeNav.click();
      });

      const knowledgeList = view.host.querySelector('[aria-label="Knowledge workspace"]');
      expect(knowledgeList?.querySelectorAll('.vl-record-card').length).toBe(2);
      expect(knowledgeList?.textContent).toContain('Device only');
      expect(knowledgeList?.textContent).toContain('Revision 1');

      // Notes view filters cleanly to kind === 'note' and has a New note shortcut
      const notesNav = Array.from(
        view.host.querySelectorAll('nav[aria-label="Workspace sections"] button'),
      ).find(b => b.textContent?.trim() === 'Notes') as HTMLButtonElement;
      await act(async () => {
        notesNav.click();
      });

      const notesWorkspace = view.host.querySelector('[aria-label="Notes workspace"]')!;
      expect(notesWorkspace.textContent).toContain('Meeting Note');
      expect(notesWorkspace.textContent).not.toContain('Hidden Fact Alpha');
      expect(notesWorkspace.textContent).not.toContain('Side Chat');

      const newNoteBtn = Array.from(notesWorkspace.querySelectorAll('button')).find(b =>
        b.textContent?.includes('New note'),
      );
      expect(newNoteBtn).not.toBeUndefined();
    } finally {
      view.unmount();
    }
  });
});
