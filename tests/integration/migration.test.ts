import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { DEVICE_ONLY, POLICY_EPOCH, openKnowledgeDb } from '../../src/core/storage/db';
import { databaseName, envelopeId, opaqueBytes, profile, seedSchema } from '../fixtures/storage/migration-fixtures';

beforeEach(async () => { await Dexie.delete(databaseName); });
afterEach(async () => { await Dexie.delete(databaseName); });

it('fresh schema initializes strict mode and durable epoch', async () => {
  const db = await openKnowledgeDb(() => { throw new Error('blocked'); });
  try {
    expect(db.verno).toBe(3);
    expect(await db.settings.get(DEVICE_ONLY)).toEqual({ key: DEVICE_ONLY, value: true });
    expect(await db.settings.get(POLICY_EPOCH)).toEqual({ key: POLICY_EPOCH, value: 0 });
  } finally { db.close(); }
});
it.each([1, 2] as const)('preserves canonical revision and opaque envelope from v%i across repeated restart', async version => {
  const row = await seedSchema(version);
  await expect(openKnowledgeDb(() => {}, async () => false)).rejects.toThrow('MIGRATION_CONFIRMATION_REQUIRED');
  const db = await openKnowledgeDb(() => {}, async (from, to) => from === version && to === 3);
  try {
    expect(db.verno).toBe(3);
    expect(await db.normalRecords.get([profile, row.id])).toEqual(row);
    expect((await db.revisions.get([profile, row.id, 1]))?.value).toEqual(row.value);
    expect((await db.vaultEnvelopes.get([profile, envelopeId]))?.ciphertext).toEqual(opaqueBytes);
    expect(await db.settings.get(POLICY_EPOCH)).toEqual({ key: POLICY_EPOCH, value: 7 });
    expect(await db.normalVectors.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  } finally { db.close(); }
  const again = await openKnowledgeDb(() => {});
  try {
    expect(await again.normalRecords.count()).toBe(1);
    expect(await again.vaultEnvelopes.count()).toBe(1);
  } finally { again.close(); }
});
it('refuses a newer schema without deleting its data', async () => {
  const row = await seedSchema(4);
  await expect(openKnowledgeDb(() => {}, async () => true)).rejects.toThrow('STORAGE_UNAVAILABLE');
  const future = new Dexie(databaseName);
  try {
    await future.open();
    expect(future.verno).toBe(4);
    expect(await future.table('normalRecords').get([profile, row.id])).toEqual(row);
  } finally { future.close(); }
});
it('aborts an interrupted write and rejects corrupt durable policy state', async () => {
  const db = await openKnowledgeDb(() => {});
  try {
    await expect(db.transaction('rw', db.settings, async () => {
      await db.settings.put({ key: POLICY_EPOCH, value: 10 });
      throw new Error('synthetic transaction fault');
    })).rejects.toThrow('synthetic transaction fault');
    expect((await db.settings.get(POLICY_EPOCH))?.value).toBe(0);
    await db.settings.put({ key: POLICY_EPOCH, value: 'corrupt' });
  } finally { db.close(); }
  await expect(openKnowledgeDb(() => {})).rejects.toThrow('STORAGE_UNAVAILABLE');
});
