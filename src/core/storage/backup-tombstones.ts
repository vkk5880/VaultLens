import {z} from 'zod';
import {identity,revision} from '../contracts/domain';
import type {RecordMetadata} from '../contracts/domain';
import type {KnowledgeDb} from './db';
import type {BackupEntry} from './backup-format';
import {parseCanonicalJson} from './backup-format';
import type {BackupInput} from './backup';
import type {JournalRow} from './schema';

type Tier='NORMAL'|'VAULT';
const marker=z.object({version:z.literal(1),id:identity,revision,tombstone:z.literal(true)}).strict();
/** Only a previously export-eligible independent non-secret record may expose an opaque deletion marker. */
export function portableDeletionTier(m:RecordMetadata):Tier|undefined{
 return m.kind!=='secret'&&m.origin==='captured'&&!m.lineage.length&&m.policy.egress!=='NEVER'?m.policy.storage:undefined;
}
export async function readPortableTombstone(db:KnowledgeDb,profileId:string,id:string,tier:Tier):Promise<JournalRow|null>{
 if(await db.normalRecords.get([profileId,id])||await db.vaultEnvelopes.get([profileId,id]))return null;
 const rows=await db.mutationJournal.where('[profileId+id]').equals([profileId,id]).toArray();
 if(rows.some(row=>row.state!=='CLEANED'))return null;
 return rows.filter(row=>row.kind==='delete'&&row.backupTier===tier).sort((a,b)=>b.revision-a.revision)[0]??null;
}
export async function listPortableTombstones(db:KnowledgeDb,profileId:string,tier:Tier){
 const rows=await db.mutationJournal.where('profileId').equals(profileId).filter(row=>row.kind==='delete'&&row.state==='CLEANED'&&row.backupTier===tier).limit(1001).toArray();
 if(rows.length>1000)throw new Error('QUOTA');
 const result=[];
 for(const id of new Set(rows.map(row=>row.id))){
  const row=await readPortableTombstone(db,profileId,id,tier);
  if(row)result.push({id,revision:row.revision,kind:'tombstone',title:'Deletion marker'});
 }
 return result;
}
export function encodePortableTombstone(row:JournalRow,tier:Tier):BackupInput{
 if(row.kind!=='delete'||row.state!=='CLEANED'||row.backupTier!==tier)throw new Error('POLICY_DENIED');
 const value=marker.parse({version:1,id:row.id,revision:row.revision,tombstone:true});
 return {id:row.id,revision:row.revision,kind:'tombstone',bytes:new TextEncoder().encode(JSON.stringify(value)),
  policy:{storage:tier,egress:'CIPHERTEXT_ONLY',sync:'NEVER',version:1},secret:false};
}
export function parsePortableTombstone(entry:BackupEntry,bytes:Uint8Array){
 const value=marker.parse(parseCanonicalJson(bytes));
 if(entry.kind!=='tombstone'||value.id!==entry.id||value.revision!==entry.revision)throw new Error('INVALID_INPUT');
 return value;
}
export async function tombstoneConflict(db:KnowledgeDb,profileId:string,id:string){
 return !!(await db.normalRecords.get([profileId,id])||await db.vaultEnvelopes.get([profileId,id])||
  await db.revisions.where('[profileId+id]').equals([profileId,id]).first()||
  await db.mutationJournal.where('[profileId+id]').equals([profileId,id]).first());
}
export async function restorePortableTombstone(db:KnowledgeDb,profileId:string,value:z.infer<typeof marker>){
 // Imported markers stay device-only, with no implicit export permission.
 await db.mutationJournal.add({profileId,id:value.id,revision:value.revision,operationId:crypto.randomUUID(),kind:'delete',state:'CLEANED'});
}
