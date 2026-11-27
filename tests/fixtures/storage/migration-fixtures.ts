import Dexie from 'dexie';
import { captureValue } from '../../../src/core/knowledge/capture';
import { DEVICE_ONLY, POLICY_EPOCH } from '../../../src/core/storage/db';
import { v1Stores, v2Stores, v3Stores } from '../../../src/core/storage/migrations';

export const databaseName = 'vaultlens-knowledge';
export const profile = 'd4c4d89d-5664-4b54-9bac-3c2a62bf4280';
export const envelopeId = 'c4c4d89d-5664-4b54-9bac-3c2a62bf4280';
export const opaqueBytes = new Uint8Array([0x1a, 0x08, 0x73, 0x99]);

export async function seedSchema(version: 1 | 2 | 4) {
  const db = new Dexie(databaseName);
  db.version(1).stores(v1Stores);
  if (version >= 2) db.version(2).stores(v2Stores);
  if (version === 4) db.version(4).stores({ ...v3Stores, future: 'id' });
  const record = captureValue(profile, { kind: 'note', title: 'migration fixture', tags: [], fields: { text: 'synthetic canonical' } });
  const row = { profileId: profile, id: record.metadata.id, value: record, policyEpoch: 7 };
  try {
    await db.open();
    await db.transaction('rw', [db.table('settings'), db.table('normalRecords'), db.table('vaultEnvelopes'), db.table('revisions')], async () => {
      await db.table('settings').bulkAdd([{ key: DEVICE_ONLY, value: true }, { key: POLICY_EPOCH, value: 7 }]);
      await db.table('normalRecords').add(row);
      await db.table('revisions').add({ profileId: profile, id: row.id, revision: 1, value: record });
      await db.table('vaultEnvelopes').add({ profileId: profile, id: envelopeId, revision: 2, envelopeVersion: 1, ciphertext: opaqueBytes });
    });
    return row;
  } finally { db.close(); }
}
