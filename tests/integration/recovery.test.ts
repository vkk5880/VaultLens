import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openKnowledgeDb } from '../../src/core/storage/db';
import type { KnowledgeDb } from '../../src/core/storage/db';
import { recoverNormalBlob } from '../../src/core/storage/recovery';
import { digestBytes, readEpoch } from '../../src/core/storage/transactions';
import { writeBlob } from '../../src/core/storage/blob-backend';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { captureValue } from '../../src/core/knowledge/capture';
import { resumeLocalDeletion } from '../../src/core/knowledge/cleanup';
import { finishTransition } from '../../src/core/knowledge/policy-transition';
import { databaseName, profile } from '../fixtures/storage/migration-fixtures';
import { installSerialLocks, operation } from '../fixtures/storage/fault-fixtures';

let db: KnowledgeDb;
beforeEach(async () => {
  await Dexie.delete(databaseName);
  installSerialLocks();
  db = await openKnowledgeDb(() => {});
});
afterEach(async () => {
  try { db?.close(); await Dexie.delete(databaseName); } finally { vi.unstubAllGlobals(); }
});
it('cleans abandoned staged bytes idempotently, preserving other blobs', async () => {
  const id = crypto.randomUUID(), other = crypto.randomUUID(), recordId = crypto.randomUUID();
  const bytes = new TextEncoder().encode('synthetic staging');
  const checksum = await digestBytes(bytes);
  for (const [blob, state] of [[id, 'STAGED'], [other, 'COMMITTED']] as const) {
    await db.blobManifest.add({ profileId: profile, id: blob, recordId, revision: 1, backend: 'idb', bytes: bytes.length, checksum, state, partition: 'NORMAL' });
    await writeBlob(db, 'idb', profile, blob, bytes);
  }
  await db.mutationJournal.add({ profileId: profile, operationId: id, id, kind: 'blob', revision: 1, state: 'STAGED' });
  db.close();
  db = await openKnowledgeDb(() => {});
  const ctx = operation(await readEpoch(db));
  expect(await recoverNormalBlob(db, ctx, id, () => true)).toBe('staging-cleaned');
  expect(await recoverNormalBlob(db, ctx, id, () => true)).toBe('unavailable');
  expect(await db.blobChunks.where('[profileId+id]').equals([profile, id]).count()).toBe(0);
  expect((await db.mutationJournal.get([profile, id]))?.state).toBe('CLEANED');
  expect(await recoverNormalBlob(db, ctx, other, () => true)).toBe('intact');
});
it('preserves damaged committed bytes and denies stale recovery', async () => {
  const id = crypto.randomUUID(), bytes = new Uint8Array([1, 2, 3]);
  await db.blobManifest.add({ profileId: profile, id, recordId: crypto.randomUUID(), revision: 1, backend: 'idb',
    bytes: bytes.length, checksum: await digestBytes(new Uint8Array([3, 2, 1])), state: 'COMMITTED', partition: 'NORMAL' });
  await writeBlob(db, 'idb', profile, id, bytes);
  await expect(recoverNormalBlob(db, operation(1), id, () => true)).rejects.toThrow('STALE_OPERATION');
  expect((await db.blobManifest.get([profile, id]))?.state).toBe('COMMITTED');
  expect(await recoverNormalBlob(db, operation(0), id, () => true)).toBe('damaged');
  expect((await db.blobManifest.get([profile, id]))?.state).toBe('DAMAGED');
  expect(await db.blobChunks.where('[profileId+id]').equals([profile, id]).count()).toBe(1);
});
it('retains a delete fence through restart and completes only after cleanup acknowledgement', async () => {
  const authority = { current: () => true, allows: () => true };
  const record = captureValue(profile, { kind: 'note', title: 'synthetic', tags: [], fields: { text: 'erase canary' } });
  let repo = new KnowledgeRepository(db, authority);
  const saved = await repo.save(operation(await readEpoch(db)), record, null);
  const deleted = await repo.fenceDelete(operation(saved.policyEpoch), record.metadata.id, 1);
  const ctx = operation(deleted.policyEpoch);
  expect(await resumeLocalDeletion(db, ctx, deleted.operationId, { current: authority.current, purgeExternal: async () => false })).toBe('pending');
  db.close();
  db = await openKnowledgeDb(() => {});
  repo = new KnowledgeRepository(db, authority);
  expect(await repo.read(ctx, record.metadata.id)).toBeNull();
  expect(await resumeLocalDeletion(db, ctx, deleted.operationId, { current: authority.current, purgeExternal: async () => true })).toBe('cleaned');
  expect(await resumeLocalDeletion(db, ctx, deleted.operationId, { current: authority.current, purgeExternal: async () => true })).toBe('cleaned');
  expect(await db.normalRecords.get([profile, record.metadata.id])).toBeUndefined();
  expect((await db.mutationJournal.get([profile, deleted.operationId]))?.state).toBe('CLEANED');
});
it('does not treat a staged encrypted transition as committed', async () => {
  const id = crypto.randomUUID(), operationId = crypto.randomUUID();
  await db.mutationJournal.add({ profileId: profile, operationId, id, revision: 2, kind: 'transition', state: 'STAGED' });
  const purgeAndVerify = vi.fn(async () => true);
  await expect(finishTransition(db, operation(0), { profileId: profile, operationId, id, revision: 2,
    policyEpoch: 0, state: 'COMMITTED', targetStorage: 'VAULT' }, { current: () => true, purgeAndVerify })).rejects.toThrow('CLEANUP_PENDING');
  expect(purgeAndVerify).not.toHaveBeenCalled();
});
