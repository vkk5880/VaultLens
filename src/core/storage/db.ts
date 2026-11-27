import Dexie from 'dexie';
import type { Table } from 'dexie';
import { v1Stores } from './migrations';
import type { StoredRecord, RevisionRow, DirtyRow, ReceiptRow, LineageRow, JournalRow, SettingRow, ScopedRow, ChunkRow, BlobManifest, BlobChunk, JobRow, VaultEnvelope } from './schema';

export class KnowledgeDb extends Dexie {
  normalRecords!: Table<StoredRecord, [string,string]>;
  vaultEnvelopes!: Table<VaultEnvelope, [string,string]>;
  normalChunks!: Table<ChunkRow, [string,string]>;
  blobManifest!: Table<BlobManifest, [string,string]>;
  blobChunks!: Table<BlobChunk, [string,string,number]>;
  jobs!: Table<JobRow, [string,string]>;
  settings!: Table<SettingRow, string>;
  revisions!: Table<RevisionRow, [string,string,number]>;
  indexState!: Table<ScopedRow, [string,string]>;
  outbox!: Table<ScopedRow, [string,string]>;
  audit!: Table<ScopedRow, [string,string]>;
  chatThreads!: Table<ScopedRow, [string,string]>;
  chatMessages!: Table<ScopedRow, [string,string]>;
  mutationJournal!: Table<JournalRow, [string,string]>;
  datasetManifest!: Table<ScopedRow, [string,string]>;
  reverseLineage!: Table<LineageRow, [string,string,number,string]>;
  dirty!: Table<DirtyRow, [string,string]>;
  receipts!: Table<ReceiptRow, [string,string]>;
  budgets!: Table<ScopedRow, [string,string]>;
  constructor() {
    super('vaultlens-knowledge');
    this.version(1).stores(v1Stores);
    this.on('versionchange', () => this.close());
  }
}
export const POLICY_EPOCH = 'origin:policyEpoch';
export const DEVICE_ONLY = 'origin:deviceOnly';
export async function openKnowledgeDb(onBlocked: () => void): Promise<KnowledgeDb> {
  const db = new KnowledgeDb();
  db.on('blocked', onBlocked);
  try {
    await db.open();
    await db.transaction('rw', db.settings, async () => {
      if (!await db.settings.get(POLICY_EPOCH)) await db.settings.add({key:POLICY_EPOCH,value:0});
      if (!await db.settings.get(DEVICE_ONLY)) await db.settings.add({key:DEVICE_ONLY,value:true});
    });
    return db;
  } catch { db.close(); throw new Error('STORAGE_UNAVAILABLE'); }
}
