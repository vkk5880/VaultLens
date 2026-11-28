import Dexie from 'dexie';
import type { Table } from 'dexie';
import type {DatasetRow} from './dataset-store';
import type {OutboxRow} from '../sync/outbox';
import type { KeyEnvelopeRow } from '../crypto/keys';
import { v1Stores, v2Stores, v3Stores, KNOWLEDGE_SCHEMA_VERSION } from './migrations';
import { additiveUpgrade } from './migration-gate';
import type { StoredRecord, RevisionRow, DirtyRow, ReceiptRow, LineageRow, JournalRow, SettingRow, ScopedRow, ChunkRow, BlobManifest, BlobChunk, JobRow, VaultEnvelope, DraftRow, ProposalRow, SummaryRow, IndexDocument, IndexGeneration, VectorRow, AuditRow } from './schema';

export class KnowledgeDb extends Dexie {
  keyEnvelopes!: Table<KeyEnvelopeRow, [string,string]>;
  normalRecords!: Table<StoredRecord, [string,string]>;
  vaultEnvelopes!: Table<VaultEnvelope, [string,string]>;
  normalChunks!: Table<ChunkRow, [string,string]>;
  blobManifest!: Table<BlobManifest, [string,string]>;
  blobChunks!: Table<BlobChunk, [string,string,number]>;
  jobs!: Table<JobRow, [string,string]>;
  settings!: Table<SettingRow, string>;
  revisions!: Table<RevisionRow, [string,string,number]>;
  indexState!: Table<IndexGeneration, [string,string]>;
  outbox!: Table<OutboxRow, [string,string]>;
  audit!: Table<AuditRow, [string,string]>;
  chatThreads!: Table<ScopedRow, [string,string]>;
  chatMessages!: Table<ScopedRow, [string,string]>;
  mutationJournal!: Table<JournalRow, [string,string]>;
  datasetManifest!: Table<DatasetRow, [string,string]>;
  reverseLineage!: Table<LineageRow, [string,string,number,string]>;
  dirty!: Table<DirtyRow, [string,string]>;
  receipts!: Table<ReceiptRow, [string,string]>;
  budgets!: Table<ScopedRow, [string,string]>;
  drafts!: Table<DraftRow,[string,string]>;
  proposals!: Table<ProposalRow,[string,string]>;
  localSummaries!: Table<SummaryRow,[string,string]>;
  indexDocuments!: Table<IndexDocument,[string,string]>;
  normalVectors!: Table<VectorRow,[string,string]>;
  constructor() {
    super('vaultlens-knowledge');
    this.version(1).stores(v1Stores);
    this.version(2).stores(v2Stores);
    this.version(3).stores(v3Stores);
    this.on('versionchange', () => this.close());
  }
}
export const POLICY_EPOCH = 'origin:policyEpoch';
export const DEVICE_ONLY = 'origin:deviceOnly';
export async function openKnowledgeDb(onBlocked: () => void,beforeUpgrade?:(from:number,to:number)=>Promise<boolean>): Promise<KnowledgeDb> {
  if(await Dexie.exists('vaultlens-knowledge')){
    const previous=new Dexie('vaultlens-knowledge');
    let version:number;
    try{await previous.open();version=previous.verno;}finally{previous.close();}
    if(version>KNOWLEDGE_SCHEMA_VERSION)throw new Error('STORAGE_UNAVAILABLE');
    if(version<KNOWLEDGE_SCHEMA_VERSION&&(!additiveUpgrade(version,KNOWLEDGE_SCHEMA_VERSION)||!beforeUpgrade||!await beforeUpgrade(version,KNOWLEDGE_SCHEMA_VERSION)))throw new Error('MIGRATION_CONFIRMATION_REQUIRED');
  }
  const db = new KnowledgeDb();
  db.on('blocked', onBlocked);
  try {
    await db.open();
    await db.transaction('rw',db.tables,async () => {
      const epochRow=await db.settings.get(POLICY_EPOCH), strict=await db.settings.get(DEVICE_ONLY);
      if(!epochRow&&!strict){
        // Never synthesize a new policy epoch for a nonempty database, including
        // encrypted keys, drafts, outbox, journals or legacy stores.
        for(const table of db.tables)if(await table.count())throw new Error('STORAGE_UNAVAILABLE');
        await db.settings.add({key:POLICY_EPOCH,value:0});
        await db.settings.add({key:DEVICE_ONLY,value:true});
      } else if(!epochRow||!strict||typeof epochRow.value!=='number'||!Number.isSafeInteger(epochRow.value)||epochRow.value<0||typeof strict.value!=='boolean') {
        throw new Error('STORAGE_UNAVAILABLE');
      }
    });
    return db;
  } catch { db.close(); throw new Error('STORAGE_UNAVAILABLE'); }
}

/** Verify the caller is inside an active transaction on `db` covering all required stores. */
export function hasActiveTransaction(db: KnowledgeDb, stores: readonly string[]): boolean {
  const tx = Dexie.currentTransaction;
  return !!tx && tx.db === db && stores.every(store => tx.storeNames.includes(store));
}

/** Read existing settings without declaring schema versions, running migrations, or creating write authority. */
export async function readExistingSettings(keys: readonly string[]): Promise<(SettingRow | undefined)[] | null> {
  const db = new Dexie('vaultlens-knowledge');
  try {
    await db.open();
    const settings = db.table<SettingRow, string>('settings');
    return await db.transaction('r', settings, () => Promise.all(keys.map(key => settings.get(key))));
  } catch {
    return null;
  } finally {
    db.close();
  }
}
