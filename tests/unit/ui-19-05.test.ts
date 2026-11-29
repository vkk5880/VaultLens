// @vitest-environment node
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoundResponseBlock } from '../../src/core/contracts/response-blocks';
import { createOperation } from '../../src/core/contracts/runtime';
import { VaultKeys } from '../../src/core/crypto/keys';
import { captureValue } from '../../src/core/knowledge/capture';
import { appendExchange, threadSchema, turnSchema } from '../../src/core/knowledge/chats';
import { projectIndexRecord } from '../../src/core/knowledge/index-projection';
import { recordChunks } from '../../src/core/knowledge/indexing';
import { completedTurn, saveCompletedNote } from '../../src/core/knowledge/notes';
import type { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { snapshotNormalBackup } from '../../src/core/storage/backup-snapshot';
import { rebindArchiveRecord } from '../../src/core/storage/archive-graph';
import { KnowledgeDb } from '../../src/core/storage/db';
import { restoreNormalBackup } from '../../src/core/storage/restore-normal';
import { normalRecord } from '../../src/core/storage/schema';
import type { NormalRecord, Turn } from '../../src/core/storage/schema';
import { prepareNormalSync } from '../../src/core/sync/sync-crypto';

const PROFILE_ID = '22222222-2222-4222-8222-222222222222';
const SOURCE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SOURCE_ID = '99999999-9999-4999-8999-999999999999';

function makeContext(purpose: 'mutate' | 'export' = 'mutate', profileId = PROFILE_ID) {
  return createOperation(
    {
      operationId: crypto.randomUUID(),
      profileId,
      policyEpoch: 0,
      configVersion: 1,
      capabilityVersion: 1,
      purpose,
    },
    10_000,
    new AbortController().signal,
  );
}

const sourceRef = {
  id: SOURCE_ID,
  profileId: PROFILE_ID,
  revision: 1,
  policyVersion: 1,
};

function makeMetricBlock(sources = [sourceRef]): BoundResponseBlock {
  return {
    version: 1,
    blockId: crypto.randomUUID(),
    kind: 'metric-strip',
    title: 'Quarterly Spend',
    observed: 'ON_DEVICE',
    grounding: sources.length > 0 ? 'exact-computed' : 'illustrative',
    sources,
    items: [
      {
        label: 'Total',
        value: '125.50',
        scale: 2,
        unit: null,
        currency: 'USD',
        denominator: '10',
      },
    ],
  };
}

function makeReferencePreviewBlock(source = sourceRef): BoundResponseBlock {
  return {
    version: 1,
    blockId: crypto.randomUUID(),
    kind: 'reference-preview',
    title: 'Source Note',
    recordKind: 'note',
    excerpt: 'Verified source excerpt text.',
    truncatedExcerpt: false,
    observed: 'ON_DEVICE',
    grounding: 'cited-source',
    source,
    sources: [source],
  };
}

describe('UI-19.05 chat persistence compatibility gate', () => {
  beforeEach(() => {
    vi.stubGlobal('isSecureContext', true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('parses legacy persisted chats without blocks unchanged', () => {
    const user: Turn = {
      id: crypto.randomUUID(),
      parentId: null,
      branchId: crypto.randomUUID(),
      role: 'user',
      text: 'What is the total?',
      status: 'complete',
      evidence: [],
    };
    const assistant: Turn = {
      id: crypto.randomUUID(),
      parentId: user.id,
      branchId: user.branchId,
      role: 'assistant',
      text: 'The total is 125.50 USD.',
      status: 'complete',
      evidence: [sourceRef],
    };
    const record = captureValue(PROFILE_ID, {
      kind: 'chat',
      title: 'Legacy Chat',
      tags: ['legacy'],
      lineage: [sourceRef],
      fields: {
        text: `${user.text}\n${assistant.text}`,
        turns: [user, assistant],
      },
    });
    expect(turnSchema.safeParse(user).success).toBe(true);
    expect(turnSchema.safeParse(assistant).success).toBe(true);
    expect(normalRecord.safeParse(record).success).toBe(true);
  });

  it('roundtrips assistant turns with valid bounded blocks and matching lineage via appendExchange', async () => {
    const ctx = makeContext('mutate');
    const thread = captureValue(PROFILE_ID, {
      kind: 'chat',
      title: 'Budget Thread',
      tags: [],
      fields: { text: '', turns: [] },
    });
    const saved: NormalRecord[] = [];
    const repo = {
      read: vi.fn(async () => thread),
      save: vi.fn(async (_ctx: unknown, next: NormalRecord) => {
        saved.push(next);
        return {
          profileId: next.metadata.profileId,
          operationId: ctx.operationId,
          digest: '0'.repeat(64),
          id: next.metadata.id,
          revision: next.metadata.revision,
          policyEpoch: 0,
        };
      }),
    } as unknown as KnowledgeRepository;

    const blocks = [makeMetricBlock([sourceRef]), makeReferencePreviewBlock(sourceRef)];
    await appendExchange(repo, ctx, thread.metadata.id, 1, 'Summarize Q1 spend', {
      text: 'Total Q1 spend is 125.50 USD.',
      evidence: [sourceRef],
      partial: false,
      inference: false,
      blocks,
    });

    expect(saved).toHaveLength(1);
    const persisted = normalRecord.parse(saved[0]);
    const parsedThread = threadSchema.parse(persisted.payload.fields);
    expect(parsedThread.turns).toHaveLength(2);
    expect(parsedThread.turns[1]?.blocks).toEqual(blocks);
    expect(persisted.metadata.lineage).toEqual([sourceRef]);
  });

  it('rejects blocks on user turns and preserves mandatory turn.text invariant', () => {
    const branchId = crypto.randomUUID();
    const userWithBlocks = {
      id: crypto.randomUUID(),
      parentId: null,
      branchId,
      role: 'user',
      text: 'Hello',
      status: 'complete',
      evidence: [],
      blocks: [makeMetricBlock([])],
    };
    const userWithEmptyBlocks = { ...userWithBlocks, blocks: [] };
    expect(turnSchema.safeParse(userWithBlocks).success).toBe(false);
    expect(turnSchema.safeParse(userWithEmptyBlocks).success).toBe(false);

    const user: Turn = {
      id: crypto.randomUUID(),
      parentId: null,
      branchId,
      role: 'user',
      text: 'Hello',
      status: 'complete',
      evidence: [],
    };
    const assistantMissingText = {
      id: crypto.randomUUID(),
      parentId: user.id,
      branchId,
      role: 'assistant',
      text: '',
      status: 'complete',
      evidence: [],
      blocks: [makeMetricBlock([])],
    };
    expect(turnSchema.safeParse(assistantMissingText).success).toBe(false);
    expect(
      threadSchema.safeParse({
        text: 'Hello\nmismatched',
        turns: [user, { ...assistantMissingText, text: 'Reply' }],
      }).success,
    ).toBe(false);
  });

  it('rejects unreferenced block sources and >256 KiB payloads without partial writes', async () => {
    const ctx = makeContext('mutate');
    const thread = captureValue(PROFILE_ID, {
      kind: 'chat',
      title: 'Strict Thread',
      tags: [],
      fields: { text: '', turns: [] },
    });
    const save = vi.fn();
    const repo = {
      read: vi.fn(async () => thread),
      save,
    } as unknown as KnowledgeRepository;

    const unreferencedSource = { ...sourceRef, id: OTHER_SOURCE_ID };
    // Unreferenced in block.sources
    await expect(
      appendExchange(repo, ctx, thread.metadata.id, 1, 'Check spend', {
        text: 'Computed total.',
        evidence: [sourceRef],
        partial: false,
        inference: false,
        blocks: [makeMetricBlock([unreferencedSource])],
      }),
    ).rejects.toThrow();

    // Unreferenced in reference-preview.source
    expect(
      turnSchema.safeParse({
        id: crypto.randomUUID(),
        parentId: crypto.randomUUID(),
        branchId: crypto.randomUUID(),
        role: 'assistant',
        text: 'Ref preview',
        status: 'complete',
        evidence: [sourceRef],
        blocks: [makeReferencePreviewBlock(unreferencedSource)],
      }).success,
    ).toBe(false);

    // >256 KiB normalRecord payload rejection without partial write
    const largeTurns: Turn[] = [];
    let parentId: string | null = null;
    const branchId = crypto.randomUUID();
    for (let i = 0; i < 5; i++) {
      const u: Turn = {
        id: crypto.randomUUID(),
        parentId,
        branchId,
        role: 'user',
        text: 'q'.repeat(12_000),
        status: 'complete',
        evidence: [],
      };
      const a: Turn = {
        id: crypto.randomUUID(),
        parentId: u.id,
        branchId,
        role: 'assistant',
        text: 'a'.repeat(12_000),
        status: 'complete',
        evidence: [],
      };
      largeTurns.push(u, a);
      parentId = a.id;
    }
    const nearLimitThread = captureValue(PROFILE_ID, {
      kind: 'chat',
      title: 'Large Thread',
      tags: [],
      fields: {
        text: largeTurns.map(t => t.text).join('\n'),
        turns: largeTurns,
      },
    });
    const largeRepo = {
      read: vi.fn(async () => nearLimitThread),
      save,
    } as unknown as KnowledgeRepository;

    const heavyBlock: BoundResponseBlock = {
      version: 1,
      blockId: crypto.randomUUID(),
      kind: 'callout',
      variant: 'summary',
      title: 'Heavy summary',
      items: Array.from({ length: 12 }, (_, idx) => `${idx}: ${'x'.repeat(1200)}`),
      observed: 'ON_DEVICE',
      grounding: 'illustrative',
      sources: [],
    };
    await expect(
      appendExchange(largeRepo, ctx, nearLimitThread.metadata.id, 1, 'Add block', {
        text: 'r'.repeat(10_000),
        evidence: [],
        partial: false,
        inference: false,
        blocks: [heavyBlock],
      }),
    ).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
  });

  it('preserves compatibility with completedTurn, saveCompletedNote, indexing, sync, and backup/restore', async () => {
    const user: Turn = {
      id: crypto.randomUUID(),
      parentId: null,
      branchId: crypto.randomUUID(),
      role: 'user',
      text: 'Summarize policy',
      status: 'complete',
      evidence: [],
    };
    const illustrativeBlock = makeMetricBlock([]);
    const assistant: Turn = {
      id: crypto.randomUUID(),
      parentId: user.id,
      branchId: user.branchId,
      role: 'assistant',
      text: 'Summary complete with 125.50 USD.',
      status: 'complete',
      evidence: [],
      blocks: [illustrativeBlock],
    };
    const baseChat = captureValue(PROFILE_ID, {
      kind: 'chat',
      title: 'Compatible Chat',
      tags: ['compat'],
      fields: {
        text: `${user.text}\n${assistant.text}`,
        turns: [user, assistant],
      },
    });
    const chat = normalRecord.parse({
      ...baseChat,
      metadata: {
        ...baseChat.metadata,
        policy: { storage: 'NORMAL', egress: 'CIPHERTEXT_ONLY', sync: 'CIPHERTEXT_OPT_IN', version: 1 },
      },
    });

    // 1. completedTurn / saveCompletedNote
    expect(completedTurn(chat, assistant.id)?.blocks).toEqual([illustrativeBlock]);
    const savedNotes: NormalRecord[] = [];
    const noteCtx = makeContext('mutate');
    const noteRepo = {
      read: vi.fn(async () => chat),
      save: vi.fn(async (_ctx: unknown, next: NormalRecord) => {
        savedNotes.push(next);
        return {
          profileId: next.metadata.profileId,
          operationId: noteCtx.operationId,
          digest: '0'.repeat(64),
          id: next.metadata.id,
          revision: 1,
          policyEpoch: 0,
        };
      }),
    } as unknown as KnowledgeRepository;
    await saveCompletedNote(noteRepo, noteCtx, chat.metadata.id, 1, assistant.id, 'Saved Note', assistant.text, true);
    expect(savedNotes[0]?.metadata.kind).toBe('note');

    // 2. FTS/lexical index projection indexes turn.text without crashing on blocks
    const chunks = await recordChunks(chat);
    expect(chunks.some(c => c.text.includes('Summary complete with 125.50 USD.'))).toBe(true);
    const eligible = new Map<string, NormalRecord>([[chat.metadata.id, chat]]);
    const indexed = await projectIndexRecord(chat, eligible);
    expect(indexed.body).toContain('Summary complete with 125.50 USD.');

    // 3. prepareNormalSync works on captured chat with illustrative blocks
    const namespace = crypto.randomUUID();
    const db = new KnowledgeDb();
    try {
      await db.delete();
      await db.open();
      await db.settings.put({ key: 'origin:policyEpoch', value: 0 });
      await db.settings.put({ key: 'origin:deviceOnly', value: false });
      const keys = new VaultKeys(db);
      const syncSignal = new AbortController().signal;
      await keys.setup(PROFILE_ID, namespace, 'sync-passphrase-for-test', 0, syncSignal);
      const { row: keyRow, key } = await keys.authenticate(PROFILE_ID, namespace, 'sync-passphrase-for-test');
      const syncKeyId = keyRow.keyId;
      const preparedSync = await prepareNormalSync(
        keys,
        {
          profileId: PROFILE_ID,
          keyId: syncKeyId,
          namespace,
          policyEpoch: 0,
          signal: syncSignal,
          key,
          current: () => true,
        },
        {
          version: 1,
          uid: 'user-1',
          namespace,
          tier: 'NORMAL',
          recordId: chat.metadata.id,
          localRevision: 1,
          baseRevision: null,
          targetRevision: crypto.randomUUID(),
          operationId: crypto.randomUUID(),
          deviceId: crypto.randomUUID(),
          generation: 1,
          policyEpoch: 1,
          tombstone: false,
        },
        chat,
      );
      expect(typeof preparedSync.wire).toBe('string');

      // 4. backup-export (snapshotNormalBackup) & restoreNormalBackup
      await db.normalRecords.put({
        profileId: PROFILE_ID,
        id: chat.metadata.id,
        value: chat,
        policyEpoch: 0,
      });
      await db.revisions.put({
        profileId: PROFILE_ID,
        id: chat.metadata.id,
        revision: 1,
        value: chat,
      });
      const exportCtx = makeContext('export', PROFILE_ID);
      const backupAuthority = {
        current: () => true,
        scope: () => ({
          strict: 'ONLINE_ALLOWED' as const,
          vaultUnlocked: false,
          humanConfirmed: true,
          chatLocalOnly: true,
          publicReviewed: false,
          capabilityVerified: true,
          ciphertextVerified: true,
          ciphertextOptIn: true,
        }),
      };
      const backupBlob = await snapshotNormalBackup(
        db,
        exportCtx,
        [chat.metadata.id],
        namespace,
        'backup-passphrase-for-test',
        backupAuthority,
        true,
      );

      const restoreProfile = crypto.randomUUID();
      await db.delete();
      const restoreDb = new KnowledgeDb();
      try {
        await restoreDb.open();
        await restoreDb.settings.put({ key: 'origin:policyEpoch', value: 0 });
        const restoreCtx = makeContext('mutate', restoreProfile);
        const restoreResult = await restoreNormalBackup(
          restoreDb,
          restoreCtx,
          backupBlob,
          'backup-passphrase-for-test',
          namespace,
          {
            current: () => true,
            approve: async () => true,
          },
        );
        expect(restoreResult.count).toBe(1);
        const restoredRow = await restoreDb.normalRecords.get([restoreProfile, chat.metadata.id]);
        expect(restoredRow).toBeDefined();
        const restoredThread = threadSchema.parse(restoredRow!.value.payload.fields);
        expect(restoredThread.turns[1]?.blocks).toEqual([illustrativeBlock]);
      } finally {
        await restoreDb.delete();
      }

      // Cross-profile rebindArchiveRecord rebinds cited block.sources and reference-preview block.source
      const citedUser: Turn = {
        id: crypto.randomUUID(),
        parentId: null,
        branchId: crypto.randomUUID(),
        role: 'user',
        text: 'Show cited source',
        status: 'complete',
        evidence: [],
      };
      const citedAssistant: Turn = {
        id: crypto.randomUUID(),
        parentId: citedUser.id,
        branchId: citedUser.branchId,
        role: 'assistant',
        text: 'Here is the cited source.',
        status: 'complete',
        evidence: [sourceRef],
        blocks: [makeMetricBlock([sourceRef]), makeReferencePreviewBlock(sourceRef)],
      };
      const citedChat = captureValue(PROFILE_ID, {
        kind: 'chat',
        title: 'Cited Chat',
        tags: [],
        lineage: [sourceRef],
        fields: {
          text: `${citedUser.text}\n${citedAssistant.text}`,
          turns: [citedUser, citedAssistant],
        },
      });
      const reboundProfile = crypto.randomUUID();
      const rebound = normalRecord.parse(rebindArchiveRecord(citedChat, reboundProfile));
      const reboundThread = threadSchema.parse(rebound.payload.fields);
      const reboundAssistant = reboundThread.turns.find(t => t.role === 'assistant')!;
      expect(reboundAssistant.blocks?.[0]?.sources[0]?.profileId).toBe(reboundProfile);
      const reboundPreview = reboundAssistant.blocks?.[1];
      expect(reboundPreview?.kind).toBe('reference-preview');
      if (reboundPreview?.kind === 'reference-preview') {
        expect(reboundPreview.source.profileId).toBe(reboundProfile);
      }
    } finally {
      await db.delete();
    }
  }, 20_000);
});
