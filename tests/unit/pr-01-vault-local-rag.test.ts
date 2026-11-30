import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOperation } from '../../src/core/contracts/runtime';
import { VaultRepository } from '../../src/core/crypto/vault-repository';
import { VaultSession } from '../../src/core/crypto/vault-session';
import { VaultWorkspace } from '../../src/core/knowledge/vault-workspace';
import { defaultPolicy, permits } from '../../src/core/policy/classification';
import type { PolicyScope } from '../../src/core/policy/classification';
import { openKnowledgeDb } from '../../src/core/storage/db';
import type { KnowledgeDb } from '../../src/core/storage/db';
import { readEpoch } from '../../src/core/storage/transactions';
import { installSerialLocks } from '../fixtures/storage/fault-fixtures';
import { databaseName, profile } from '../fixtures/storage/migration-fixtures';

const PASSWORD = 'synthetic-pr01-vault-passphrase';
const NAMESPACE = 'b0000000-0000-4000-8000-000000000001';

let db: KnowledgeDb;
let workspace: VaultWorkspace | null = null;

function makeFile(content: string | Uint8Array, name: string, type: string): File {
  const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content;
  const copy = new Uint8Array(bytes);
  return Object.assign(new File([copy], name, { type }), {
    arrayBuffer: async () =>
      copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
  });
}

function makeOp(
  purpose: 'retrieve' | 'infer' | 'sync' | 'export' | 'capture',
  epoch: number,
) {
  return createOperation(
    {
      operationId: crypto.randomUUID(),
      profileId: profile,
      policyEpoch: epoch,
      configVersion: 1,
      capabilityVersion: 1,
      purpose,
    },
    30_000,
    new AbortController().signal,
  );
}

beforeEach(async () => {
  await Dexie.delete(databaseName);
  installSerialLocks();
  vi.stubGlobal('isSecureContext', true);
  db = await openKnowledgeDb(() => {});
});

afterEach(async () => {
  try {
    workspace?.close();
    workspace = null;
    db?.close();
    await Dexie.delete(databaseName);
  } finally {
    vi.unstubAllGlobals();
  }
});

describe('pr-01 unlocked vault local-ai rag access', () => {
  it('returns [] when locked, serves all unlocked vault kinds in memory without plaintext leakage, and returns [] after lock', async () => {
    workspace = await VaultWorkspace.open(
      db,
      profile,
      new AbortController().signal,
    );

    expect(workspace.snapshot().unlocked).toBe(false);
    expect(await workspace.readUnlockedForLocalAI()).toEqual([]);

    await workspace.unlock(PASSWORD, true);
    expect(workspace.snapshot().unlocked).toBe(true);

    const noteCanary = 'PR01_NOTE_CANARY_ALPHA';
    const chatUserCanary = 'PR01_CHAT_USER_CANARY';
    const chatReplyCanary = 'PR01_CHAT_TURN2_CANARY';
    const secretCanary = 'PR01_SECRET_CANARY_TOKEN';
    const docCanary = 'PR01_DOC_TEXT_CANARY';
    const jsonCanary = '{"canary":"PR01_JSON_ATTACHMENT"}';
    const largeTextCanary = 'X'.repeat(64 * 1024 + 1);

    const noteId = await workspace.capture('note', 'Vault Note', noteCanary);
    const chatId = await workspace.capture('chat', 'Vault Chat', chatUserCanary);
    const chatItems = await workspace.list();
    expect(chatItems.some(i => i.id === chatId)).toBe(true);

    const sessionRevealChat = await workspace.reveal(chatId, true);
    await workspace.appendChat(sessionRevealChat, chatReplyCanary);

    const secretId = await workspace.capture('secret', 'API Token', secretCanary);
    const untitledSecretId = await workspace.capture('secret', '', 'UNTITLED_SECRET_VALUE');

    const txtFile = makeFile(docCanary, 'vault-brief.txt', 'text/plain');
    const txtDocId = await workspace.captureDocument(txtFile);

    const jsonFile = makeFile(jsonCanary, 'config.json', 'application/json');
    const jsonDocId = await workspace.captureDocument(jsonFile);

    const xmlCanary = '<secret-note>PR01_XML_ATTACHMENT</secret-note>';
    const xmlFile = makeFile(xmlCanary, 'data.xml', 'application/xml');
    const xmlDocId = await workspace.captureDocument(xmlFile);

    const largeFile = makeFile(largeTextCanary, 'huge.txt', 'text/plain');
    const largeDocId = await workspace.captureDocument(largeFile);

    const binaryFile = makeFile(
      new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      'scan.pdf',
      'application/pdf',
    );
    const binaryDocId = await workspace.captureDocument(binaryFile);

    // Aborted signal short-circuits cleanly
    const aborted = new AbortController();
    aborted.abort();
    expect(await workspace.readUnlockedForLocalAI(aborted.signal)).toEqual([]);

    const ragItems = await workspace.readUnlockedForLocalAI();
    expect(Object.isFrozen(ragItems)).toBe(true);
    expect(ragItems).toHaveLength(9);

    const byId = new Map(ragItems.map(item => [item.id, item]));
    expect(byId.get(noteId)).toMatchObject({
      id: noteId,
      profileId: profile,
      kind: 'note',
      title: 'Vault Note',
      text: noteCanary,
    });
    expect(byId.get(chatId)).toMatchObject({
      id: chatId,
      kind: 'chat',
      title: 'Vault Chat',
      text: `User: ${chatUserCanary}\nUser: ${chatReplyCanary}`,
    });
    expect(byId.get(secretId)).toMatchObject({
      id: secretId,
      kind: 'secret',
      title: 'API Token',
      text: secretCanary,
    });
    expect(byId.get(untitledSecretId)).toMatchObject({
      id: untitledSecretId,
      kind: 'secret',
      title: 'Protected secret',
      text: 'UNTITLED_SECRET_VALUE',
    });
    expect(byId.get(txtDocId)).toMatchObject({
      id: txtDocId,
      kind: 'document',
      title: 'vault-brief.txt',
      text: docCanary,
    });
    expect(byId.get(jsonDocId)).toMatchObject({
      id: jsonDocId,
      kind: 'document',
      title: 'config.json',
      text: jsonCanary,
    });
    expect(byId.get(xmlDocId)).toMatchObject({
      id: xmlDocId,
      kind: 'document',
      title: 'data.xml',
      text: xmlCanary,
    });
    // Attachments > 64 KiB and non-text binary attachments are not decoded into RAG text
    expect(byId.get(largeDocId)?.text).toBe('');
    expect(byId.get(binaryDocId)?.text).toBe('');

    // Zero plaintext leakage to normalRecords, normalChunks, indexDocuments, normalVectors, revisions, localSummaries, or raw ciphertext
    expect(await db.normalRecords.count()).toBe(0);
    expect(await db.normalChunks.count()).toBe(0);
    expect(await db.indexDocuments.count()).toBe(0);
    expect(await db.normalVectors.count()).toBe(0);
    expect(await db.revisions.count()).toBe(0);
    expect(await db.localSummaries.count()).toBe(0);
    const envelopes = await db.vaultEnvelopes.toArray();
    expect(envelopes.length).toBe(9);
    const decoder = new TextDecoder();
    for (const env of envelopes) {
      const raw = decoder.decode(env.ciphertext);
      expect(raw).not.toContain(noteCanary);
      expect(raw).not.toContain(secretCanary);
      expect(raw).not.toContain(chatUserCanary);
      expect(raw).not.toContain(docCanary);
    }

    // Locking immediately revokes Local AI RAG access
    await workspace.lock();
    expect(workspace.snapshot().unlocked).toBe(false);
    expect(await workspace.readUnlockedForLocalAI()).toEqual([]);
  });

  it('enforces purpose/intent gates on VaultRepository and keeps manual secret reveal confirmation intact', async () => {
    const session = new VaultSession(db, profile, NAMESPACE, () => {});
    const repo = new VaultRepository(db, session, () => true);

    try {
      await session.unlock(PASSWORD, true);
      const now = new Date().toISOString();
      const secretId = crypto.randomUUID();
      const noteId = crypto.randomUUID();

      await repo.create(
        makeOp('capture', await readEpoch(db)),
        {
          metadata: {
            schemaVersion: 1,
            id: secretId,
            profileId: profile,
            revision: 1,
            kind: 'secret',
            policy: { storage: 'VAULT', egress: 'NEVER', sync: 'NEVER', version: 1 },
            createdAt: now,
            updatedAt: now,
            state: 'active',
            lineage: [],
            origin: 'captured',
          },
          payload: {
            title: 'Master Key',
            tags: ['keys'],
            capturedAt: now,
            mime: null,
            hash: null,
            fields: { text: 'SECRET_PAYLOAD_99' },
          },
        },
        true,
      );

      await repo.create(
        makeOp('capture', await readEpoch(db)),
        {
          metadata: {
            schemaVersion: 1,
            id: noteId,
            profileId: profile,
            revision: 1,
            kind: 'note',
            policy: { storage: 'VAULT', egress: 'NEVER', sync: 'NEVER', version: 1 },
            createdAt: now,
            updatedAt: now,
            state: 'active',
            lineage: [],
            origin: 'captured',
          },
          payload: {
            title: 'Fenced Note',
            tags: [],
            capturedAt: now,
            mime: null,
            hash: null,
            fields: { text: 'SHOULD_BE_SKIPPED_WHEN_JOURNAL_DIRTY' },
          },
        },
        true,
      );

      // Manual secret read without confirmation remains denied
      await expect(
        repo.read(makeOp('retrieve', await readEpoch(db)), secretId, 'manual', false),
      ).rejects.toThrow('POLICY_DENIED');

      // Manual secret read with confirmation succeeds
      const manualSecret = await repo.read(
        makeOp('retrieve', await readEpoch(db)),
        secretId,
        'manual',
        true,
      );
      expect(manualSecret.payload.fields.text).toBe('SECRET_PAYLOAD_99');

      // local-model intent succeeds for retrieve and infer purposes on unlocked vault (including secret)
      const inferSecret = await repo.read(
        makeOp('infer', await readEpoch(db)),
        secretId,
        'local-model',
      );
      expect(inferSecret.payload.fields.text).toBe('SECRET_PAYLOAD_99');

      const retrieveSecret = await repo.read(
        makeOp('retrieve', await readEpoch(db)),
        secretId,
        'local-model',
      );
      expect(retrieveSecret.payload.fields.text).toBe('SECRET_PAYLOAD_99');

      // Disallowed purposes (sync, export) are denied
      await expect(
        repo.read(makeOp('sync', await readEpoch(db)), secretId, 'local-model'),
      ).rejects.toThrow('POLICY_DENIED');
      await expect(
        repo.listUnlockedForLocalAI(makeOp('export', await readEpoch(db))),
      ).rejects.toThrow('POLICY_DENIED');

      // Uncleaned mutationJournal entries are skipped by listUnlockedForLocalAI
      await db.mutationJournal.add({
        profileId: profile,
        id: noteId,
        operationId: crypto.randomUUID(),
        revision: 2,
        kind: 'transition',
        state: 'STAGED',
      });
      const items = await repo.listUnlockedForLocalAI(
        makeOp('infer', await readEpoch(db)),
      );
      expect(items.map(i => i.id)).toEqual([secretId]);

      // Locking session denies listUnlockedForLocalAI and local-model read
      session.beginLock();
      session.endLock();
      await expect(
        repo.listUnlockedForLocalAI(makeOp('infer', await readEpoch(db))),
      ).rejects.toThrow('POLICY_DENIED');
      await expect(
        repo.read(makeOp('infer', await readEpoch(db)), secretId, 'local-model'),
      ).rejects.toThrow('POLICY_DENIED');
    } finally {
      session.dispose();
    }
  });

  it('preserves existing classification.ts policy guarantees for secrets and cloud-ai', () => {
    const scope: PolicyScope = {
      strict: 'ONLINE_ALLOWED',
      vaultUnlocked: true,
      chatLocalOnly: false,
      humanConfirmed: true,
      publicReviewed: true,
      capabilityVerified: true,
      ciphertextVerified: true,
      ciphertextOptIn: true,
    };
    const secretPolicy = { ...defaultPolicy, storage: 'VAULT' as const };
    expect(permits(secretPolicy, true, 'model-read', scope)).toBe(false);
    expect(permits(secretPolicy, true, 'cloud-ai', scope)).toBe(false);
    expect(permits(secretPolicy, true, 'reveal', scope)).toBe(true);
  });
});
