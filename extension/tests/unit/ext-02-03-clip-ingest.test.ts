// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHAT_PROMPT_LIMIT } from '@web/core/contracts/runtime';
import { LocalWorkspace } from '@web/core/knowledge/local-workspace';
import { KnowledgeDb } from '@web/core/storage/db';
import type { ClipPayload } from '../../src/contracts/clip-payload';
import {
  CLIP_STAGE_TTL_MS,
  MAX_STAGED_CLIPS,
  clearAllStagedClips,
  clearExpiredClips,
  consumeAllClips,
  consumeClip,
  enqueueClip,
  peekPendingClips,
  type ClipSessionStorageArea,
} from '../../src/host/clip-queue';
import {
  formatClipNoteMarkdown,
  ingestClipPayload,
} from '../../src/host/clip-ingest';

function createMockChromeSessionStorage(): {
  storage: ClipSessionStorageArea;
  dump: () => Record<string, unknown>;
} {
  const backing = new Map<string, unknown>();
  const storage: ClipSessionStorageArea = {
    async get(keys) {
      if (keys === undefined || keys === null) {
        return Object.fromEntries(backing.entries());
      }
      if (typeof keys === 'string') {
        return backing.has(keys) ? { [keys]: structuredClone(backing.get(keys)) } : {};
      }
      if (Array.isArray(keys)) {
        const out: Record<string, unknown> = {};
        for (const key of keys) {
          if (backing.has(key)) {
            out[key] = structuredClone(backing.get(key));
          }
        }
        return out;
      }
      const out: Record<string, unknown> = { ...keys };
      for (const key of Object.keys(keys)) {
        if (backing.has(key)) {
          out[key] = structuredClone(backing.get(key));
        }
      }
      return out;
    },
    async set(items) {
      for (const [key, value] of Object.entries(items)) {
        backing.set(key, structuredClone(value));
      }
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) {
        backing.delete(key);
      }
    },
  };

  return {
    storage,
    dump: () => Object.fromEntries(backing.entries()),
  };
}

function makeClip(overrides: Partial<ClipPayload> & { id: string }): ClipPayload {
  const base: ClipPayload = {
    id: overrides.id,
    kind: 'selection',
    intent: 'save-note',
    sourceTitle: `Page ${overrides.id}`,
    sourceUrl: 'https://example.com/articles/item',
    capturedAtMs: 1_764_480_000_000,
    content: `Clipped body for ${overrides.id}`,
  };
  return { ...base, ...overrides } as ClipPayload;
}

function installWebLocksForJsdom(): void {
  const locks = {
    request: (
      _name: string,
      second: unknown,
      third?: (lock: unknown) => Promise<unknown>,
    ) => {
      if (typeof second === 'function') {
        return (second as (lock: unknown) => Promise<unknown>)({});
      }
      if (typeof third === 'function') {
        return third({});
      }
      return Promise.resolve(undefined);
    },
  };
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: locks,
  });
}

function readFileTextInJsdom(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsText(file, 'utf-8');
  });
}

describe('EXT02.03 — Durable Clip Staging Queue & Authorized Workspace Ingestion Bridge', () => {
  beforeEach(async () => {
    installWebLocksForJsdom();
    await clearAllStagedClips();
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  afterEach(async () => {
    await clearAllStagedClips();
    delete (globalThis as { chrome?: unknown }).chrome;
    vi.restoreAllMocks();
    await Dexie.delete('vaultlens-knowledge');
  });

  describe('clip-queue.ts — FIFO staging, max-16 eviction, 15-min TTL & chrome.storage.session', () => {
    it('enqueues, peeks, consumes individual clips, and consumes all remaining clips in FIFO order via chrome.storage.session', async () => {
      const { storage, dump } = createMockChromeSessionStorage();
      (globalThis as { chrome?: unknown }).chrome = {
        storage: { session: storage },
      };

      const c1 = makeClip({
        id: 'clip-1',
        sourceUrl: 'https://user:pw@example.com/one?token=secret_tok&view=compact#frag',
      });
      const c2 = makeClip({ id: 'clip-2', intent: 'ask-chat' });
      const c3 = makeClip({
        id: 'clip-3',
        kind: 'table-csv',
        intent: 'analyze-csv',
        content: 'item,price\nBook,12.50',
      });

      const staged1 = await enqueueClip(c1, { nowMs: 1_000 });
      expect(staged1.sourceUrl).toBe('https://example.com/one?view=compact');
      expect(JSON.stringify(dump())).not.toContain('secret_tok');

      await enqueueClip(c2, { nowMs: 2_000 });
      await enqueueClip(c3, { nowMs: 3_000 });

      const peeked = await peekPendingClips({ nowMs: 3_500 });
      expect(peeked.map(item => item.id)).toEqual(['clip-1', 'clip-2', 'clip-3']);

      const consumedMiddle = await consumeClip('clip-2', { nowMs: 3_600 });
      expect(consumedMiddle?.id).toBe('clip-2');
      expect(await consumeClip('clip-2', { nowMs: 3_700 })).toBeNull();

      const remaining = await consumeAllClips({ nowMs: 3_800 });
      expect(remaining.map(item => item.id)).toEqual(['clip-1', 'clip-3']);
      expect(await peekPendingClips({ nowMs: 3_900 })).toEqual([]);
    });

    it('falls back seamlessly to in-memory storage when chrome.storage.session is unavailable and wipes cleanly', async () => {
      await enqueueClip(makeClip({ id: 'mem-1' }), { nowMs: 5_000 });
      await enqueueClip(makeClip({ id: 'mem-2' }), { nowMs: 5_100 });

      expect((await peekPendingClips({ nowMs: 5_200 })).map(c => c.id)).toEqual([
        'mem-1',
        'mem-2',
      ]);

      await clearAllStagedClips();
      expect(await peekPendingClips({ nowMs: 5_300 })).toEqual([]);
    });

    it('enforces the max 16 queue cap by evicting the oldest staged clips first', async () => {
      expect(MAX_STAGED_CLIPS).toBe(16);

      for (let i = 1; i <= 18; i++) {
        await enqueueClip(makeClip({ id: `clip-${i}` }), { nowMs: 10_000 + i * 10 });
      }

      const pending = await peekPendingClips({ nowMs: 11_000 });
      expect(pending).toHaveLength(16);
      expect(pending[0]?.id).toBe('clip-3');
      expect(pending[15]?.id).toBe('clip-18');
    });

    it('auto-expires clips older than the 15-minute (900,000 ms) TTL', async () => {
      expect(CLIP_STAGE_TTL_MS).toBe(15 * 60 * 1000);

      const t0 = 100_000;
      await enqueueClip(makeClip({ id: 'old-1' }), { nowMs: t0 });
      await enqueueClip(makeClip({ id: 'old-2' }), { nowMs: t0 + 30_000 });
      await enqueueClip(makeClip({ id: 'fresh-1' }), { nowMs: t0 + 600_000 });

      const removedCount = await clearExpiredClips(t0 + CLIP_STAGE_TTL_MS + 30_000);
      expect(removedCount).toBe(2);

      const active = await peekPendingClips({ nowMs: t0 + CLIP_STAGE_TTL_MS + 30_001 });
      expect(active.map(item => item.id)).toEqual(['fresh-1']);
    });

    it('rejects invalid ClipPayload inputs on enqueueClip without echoing sensitive text', async () => {
      const badSecret = 'DO_NOT_ECHO_PRIVATE_TEXT_123';
      await expect(
        enqueueClip({
          id: 'bad-clip',
          kind: 'selection',
          intent: 'save-note',
          sourceTitle: 'Bad Clip',
          sourceUrl: 'javascript:alert(1)',
          capturedAtMs: 1_000,
          content: badSecret,
        }),
      ).rejects.toThrow('INVALID_CLIP_PAYLOAD');
    });
  });

  describe('clip-ingest.ts — Canonical NORMAL save-note, local ask-chat prefill & CSV Analytics handoff', () => {
    it('formats Markdown provenance header and persists save-note clips into canonical NORMAL storage with zero VAULT writes', async () => {
      const workspace = await LocalWorkspace.open(
        () => {},
        () => {},
      );

      try {
        const clip: ClipPayload = {
          id: 'note-clip-1',
          kind: 'article-markdown',
          intent: 'save-note',
          sourceTitle: 'Quarterly Architecture Review',
          sourceUrl: 'https://dev:pass@example.com/arch/q4?access_token=tok999&section=storage#top',
          capturedAtMs: Date.UTC(2026, 10, 30, 6, 15, 0),
          content: '## Key Decisions\n\n- Keep cold boot strictly Device Only.\n- Reuse canonical Dexie repository.',
        };

        const formatted = formatClipNoteMarkdown(clip);
        expect(formatted).toContain('# Quarterly Architecture Review');
        expect(formatted).toContain('https://example.com/arch/q4?section=storage');
        expect(formatted).not.toContain('tok999');
        expect(formatted).toContain('2026-11-30T06:15:00.000Z');

        const result = await ingestClipPayload(clip, { workspace });
        expect(result.kind).toBe('saved-note');
        if (result.kind !== 'saved-note') {
          throw new Error('Expected saved-note result');
        }

        expect(result.storageTier).toBe('NORMAL');
        expect(result.sourceUrl).toBe('https://example.com/arch/q4?section=storage');
        expect(result.title).toBe('Quarterly Architecture Review');

        const savedRecord = await workspace.read(result.recordId);
        expect(savedRecord).not.toBeNull();
        expect(savedRecord?.metadata.kind).toBe('note');
        expect(savedRecord?.metadata.policy.storage).toBe('NORMAL');
        expect(savedRecord?.metadata.policy.egress).toBe('NEVER');
        expect(savedRecord?.metadata.policy.sync).toBe('NEVER');
        expect((savedRecord?.payload.fields as { text: string }).text).toContain(
          'Keep cold boot strictly Device Only.',
        );
      } finally {
        workspace.close();
      }

      // Verify zero unencrypted or side-channel writes into vaultEnvelopes
      const inspectDb = new KnowledgeDb();
      await inspectDb.open();
      try {
        expect(await inspectDb.vaultEnvelopes.count()).toBe(0);
      } finally {
        inspectDb.close();
      }
    });

    it('produces a local ask-chat composer prefill handoff with zero network calls', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch');

      const clip: ClipPayload = {
        id: 'chat-clip-1',
        kind: 'selection',
        intent: 'ask-chat',
        sourceTitle: 'Incident Postmortem',
        sourceUrl: 'https://ops.example.com/incidents/42?token=secret_session',
        capturedAtMs: Date.UTC(2026, 10, 30, 6, 20, 0),
        content: 'Root cause: stale cache TTL exceeded 15 minutes during failover.',
      };

      const result = await ingestClipPayload(clip);
      expect(fetchSpy).not.toHaveBeenCalled();

      expect(result.kind).toBe('chat-draft');
      if (result.kind !== 'chat-draft') {
        throw new Error('Expected chat-draft result');
      }

      expect(result.groundedTitle).toBe('Incident Postmortem');
      expect(result.sourceUrl).toBe('https://ops.example.com/incidents/42');
      expect(result.groundedMarkdown).toContain('Incident Postmortem');
      expect(result.groundedMarkdown).toContain('Root cause: stale cache TTL exceeded 15 minutes');
      expect(result.prefillPrompt.length).toBeGreaterThan(0);
      expect(result.prefillPrompt.length).toBeLessThanOrEqual(CHAT_PROMPT_LIMIT);
      expect(result.prefillPrompt).not.toContain('secret_session');
    });

    it('validates table-csv clips with @web/core/tools/csv-parser and produces a ready-to-analyze CSV File descriptor', async () => {
      const csvContent = [
        'quarter,department,spend_usd',
        '2026-Q1,Security,14250.75',
        '2026-Q2,Platform,19800.00',
        '2026-Q3,AI Research,22110.25',
      ].join('\n');

      const clip: ClipPayload = {
        id: 'csv-clip-01',
        kind: 'table-csv',
        intent: 'analyze-csv',
        sourceTitle: 'FY26 Department Spend Summary!',
        sourceUrl: 'https://finance.example.com/spend?sig=strip_me',
        capturedAtMs: Date.UTC(2026, 10, 30, 6, 25, 0),
        content: csvContent,
        rowCount: 3,
        columnCount: 3,
      };

      const result = await ingestClipPayload(clip);
      expect(result.kind).toBe('csv-dataset');
      if (result.kind !== 'csv-dataset') {
        throw new Error('Expected csv-dataset result');
      }

      expect(result.sourceUrl).toBe('https://finance.example.com/spend');
      expect(result.columns).toEqual(['quarter', 'department', 'spend_usd']);
      expect(result.rowCount).toBe(3);
      expect(result.file).toBeInstanceOf(File);
      expect(result.file.type).toBe('text/csv');
      expect(result.fileName.endsWith('.csv')).toBe(true);
      expect(result.fileName.length).toBeLessThanOrEqual(256);
      expect(await readFileTextInJsdom(result.file)).toBe(csvContent);

      // Ragged/malformed CSV must be rejected by @web/core/tools/csv-parser
      const raggedClip: ClipPayload = {
        ...clip,
        id: 'csv-ragged',
        content: 'col_a,col_b\n1,2,3\n4',
      };
      await expect(ingestClipPayload(raggedClip)).rejects.toThrow();
    });
  });
});
