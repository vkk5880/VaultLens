import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openKnowledgeDb } from '../../src/core/storage/db';
import type { KnowledgeDb } from '../../src/core/storage/db';
import { readEpoch } from '../../src/core/storage/transactions';
import { createOperation } from '../../src/core/contracts/runtime';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { captureValue } from '../../src/core/knowledge/capture';
import { finishTransition } from '../../src/core/knowledge/policy-transition';
import { VaultSession } from '../../src/core/crypto/vault-session';
import { VaultRepository } from '../../src/core/crypto/vault-repository';
import { VaultTransition } from '../../src/core/crypto/vault-transition';
import { databaseName, profile } from '../fixtures/storage/migration-fixtures';
import { installSerialLocks, operation } from '../fixtures/storage/fault-fixtures';

const password = 'synthetic recovery test passphrase';
const namespace = 'a0000000-0000-4000-8000-000000000009';
const canary = 'VL9_VAULT_RECOVERY_CANARY';
const authority = { current: () => true, allows: () => true };
let db: KnowledgeDb;
let session: VaultSession;
const makeSession = () => new VaultSession(db, profile, namespace, () => {});
const normal = () => new KnowledgeRepository(db, authority);
const transition = () => new VaultTransition(db, session, authority.current);
const vault = () => new VaultRepository(db, session, authority.current);
const context = async () => operation(await readEpoch(db));
const readContext = async () => createOperation({
  operationId: crypto.randomUUID(), profileId: profile, policyEpoch: await readEpoch(db),
  configVersion: 1, capabilityVersion: 1, purpose: 'retrieve',
}, 30000, new AbortController().signal);

beforeEach(async () => {
  await Dexie.delete(databaseName);
  installSerialLocks();
  vi.stubGlobal('isSecureContext', true);
  db = await openKnowledgeDb(() => {});
  session = makeSession();
});
afterEach(async () => {
  try { session?.dispose(); db?.close(); await Dexie.delete(databaseName); }
  finally { vi.unstubAllGlobals(); }
});
async function restart() {
  session.dispose();
  db.close();
  db = await openKnowledgeDb(() => {});
  session = makeSession();
}
async function seed() {
  const record = captureValue(profile, { kind: 'note', title: canary, tags: [], fields: { text: canary } });
  const saved = await normal().save(await context(), record, null);
  await session.unlock(password, true);
  return { id: record.metadata.id, revision: saved.revision };
}

it('recovers FENCED → STAGED → COMMITTED → CLEANED across faults and restarts', async () => {
  const { id, revision } = await seed();
  await expect(transition().fence(await context(), id, revision, false)).rejects.toThrow('POLICY_DENIED');
  expect(await db.mutationJournal.count()).toBe(0);
  expect(await normal().read(await context(), id)).not.toBeNull();

  const fenced = await transition().fence(await context(), id, revision, true);
  const journalKey: [string, string] = [profile, fenced.operationId];
  expect(session.unlocked).toBe(false);
  expect(await normal().read(await context(), id)).toBeNull();
  expect((await db.mutationJournal.get(journalKey))?.state).toBe('FENCED');

  await restart();
  await session.unlock(password);
  const journal = db.mutationJournal;
  const failCommit = (changes: Partial<{ state: string }>) => {
    if (changes.state === 'COMMITTED') throw new Error('synthetic commit interruption');
  };
  journal.hook('updating', failCommit);
  try {
    await expect(transition().resume(await context(), fenced.operationId)).rejects.toThrow();
  } finally { journal.hook('updating').unsubscribe(failCommit); }
  expect((await journal.get(journalKey))?.state).toBe('STAGED');
  const staged = await db.vaultEnvelopes.get([profile, id]);
  expect(staged?.revision).toBe(revision + 1);
  expect(new TextDecoder().decode(staged?.ciphertext)).not.toContain(canary);
  await expect(vault().read(await readContext(), id, 'manual')).rejects.toThrow('POLICY_DENIED');

  await restart();
  await session.unlock(password);
  const committed = await transition().resume(await context(), fenced.operationId);
  expect(committed.state).toBe('COMMITTED');
  expect(await db.vaultEnvelopes.count()).toBe(1);
  expect((await db.vaultEnvelopes.get([profile, id]))?.ciphertext).toEqual(staged?.ciphertext);
  expect(await normal().read(await context(), id)).toBeNull();
  await expect(vault().read(await readContext(), id, 'manual')).rejects.toThrow('POLICY_DENIED');

  // There are no external index/worker participants in this isolated deterministic cohort.
  const denyCleanup = { current: authority.current, purgeAndVerify: async () => false };
  expect(await finishTransition(db, await context(), committed, denyCleanup)).toBe('pending');
  expect((await db.mutationJournal.get(journalKey))?.state).toBe('COMMITTED');

  await restart();
  await session.unlock(password);
  const resumed = await transition().resume(await context(), fenced.operationId);
  const cleanup = { current: authority.current, purgeAndVerify: async () => true };
  expect(await finishTransition(db, await context(), resumed, cleanup)).toBe('cleaned');
  expect(await finishTransition(db, await context(), resumed, cleanup)).toBe('cleaned');
  expect(await db.normalRecords.get([profile, id])).toBeUndefined();
  expect(await db.revisions.where('[profileId+id]').equals([profile, id]).count()).toBe(0);
  expect(await db.normalChunks.where('[profileId+recordId]').equals([profile, id]).count()).toBe(0);
  expect(await db.vaultEnvelopes.count()).toBe(1);
  expect((await db.mutationJournal.get(journalKey))?.state).toBe('CLEANED');
  const result = await vault().read(await readContext(), id, 'manual');
  expect(result.metadata.revision).toBe(revision + 1);
  expect(result.payload.title).toBe(canary);

  session.invalidate();
  await expect(vault().read(await readContext(), id, 'manual')).rejects.toThrow('POLICY_DENIED');
}, 30000);

it('does not publish an encrypted pointer after the unlock is invalidated', async () => {
  const { id, revision } = await seed();
  const fenced = await transition().fence(await context(), id, revision, true);
  await session.unlock(password);
  session.invalidate();
  await expect(transition().resume(await context(), fenced.operationId)).rejects.toThrow('POLICY_DENIED');
  expect((await db.mutationJournal.get([profile, fenced.operationId]))?.state).toBe('FENCED');
  expect(await db.vaultEnvelopes.count()).toBe(0);
  expect(await normal().read(await context(), id)).toBeNull();
}, 20000);
