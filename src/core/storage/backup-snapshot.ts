import {readPortableTombstone,encodePortableTombstone} from './backup-tombstones';
import {z} from 'zod';
import {identity,revision} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {PolicyScope} from '../policy/classification';
import {permits} from '../policy/classification';
import {normalRecord,documentFields} from './schema';
import {DEVICE_ONLY} from './db';
import type {KnowledgeDb} from './db';
import {readEpoch,digestBytes} from './transactions';
import {readBlob} from './blob-backend';
import type {BlobManifest,NormalRecord} from './schema';
import {withWriter} from './writer-lock';
import {createBackup} from './backup';
import type {BackupInput} from './backup';
import {validateArchiveGraph} from './archive-graph';
import type {ArchiveGroup} from './archive-graph';
import {MAX_BACKUP_BYTES,MAX_BACKUP_ENTRIES,MAX_BACKUP_ENTRY} from './backup-format';

export function attachmentRefs(value:NormalRecord):string[]{
 if(value.metadata.kind==='document')return documentFields.parse(value.payload.fields).attachmentIds;
 if(value.metadata.kind==='dataset')return [identity.parse((value.payload.fields as {attachmentId:unknown}).attachmentId)];
 return [];
}
const archiveBlob=z.object({id:identity,revision,checksum:z.string().regex(/^[a-f0-9]{64}$/)}).strict();
export const normalArchive=z.object({value:normalRecord,history:z.array(normalRecord).max(64),blobs:z.array(archiveBlob).max(10).optional()}).strict().superRefine((v,ctx)=>{
 const m=v.value.metadata;
 if(m.state!=='active'||
  v.history.some(h=>h.metadata.id!==m.id||h.metadata.profileId!==m.profileId||h.metadata.kind!==m.kind||
   h.metadata.revision>m.revision)||
  new Set(v.history.map(h=>h.metadata.revision)).size!==v.history.length||
  new Set((v.blobs??[]).map(b=>b.id)).size!==(v.blobs??[]).length)
  ctx.addIssue({code:'custom',message:'Unsupported archive record'});
 const refs=new Set([v.value,...v.history].flatMap(attachmentRefs)),blobs=v.blobs??[];
 if(refs.size!==blobs.length||blobs.some(b=>!refs.has(b.id)||b.revision>m.revision)||
  [v.value,...v.history].some(row=>row.metadata.kind==='document'&&attachmentRefs(row).length>0&&
   !attachmentRefs(row).every(id=>blobs.some(b=>b.id===id&&b.checksum===row.payload.hash))))
  ctx.addIssue({code:'custom',message:'Missing or inconsistent attachment'});
});
export interface BackupAuthority{
 current(ctx:OperationContext):boolean;
 scope(ctx:OperationContext):PolicyScope;
}
export function checkBackupContext(ctx:OperationContext,authority:BackupAuthority){
 if(ctx.purpose!=='export'||ctx.signal.aborted||performance.now()>=ctx.deadline||!authority.current(ctx)||
  authority.scope(ctx).strict!=='ONLINE_ALLOWED'||!authority.scope(ctx).humanConfirmed)
  throw new Error('POLICY_DENIED');
}
/** Snapshot selected independent Normal records under the canonical writer lock.
 * Returns encrypted bytes only; file delivery still requires exact Group 03 export admission.
 */
export async function snapshotNormalBackup(db:KnowledgeDb,ctx:OperationContext,ids:readonly string[],
 namespace:string,password:string,authority:BackupAuthority,includeHistory=true):Promise<Blob>{
 identity.parse(namespace);
 const selected=ids.map(id=>identity.parse(id));
 if(!selected.length||selected.length>MAX_BACKUP_ENTRIES||new Set(selected).size!==selected.length)throw new Error('INVALID_INPUT');
 checkBackupContext(ctx,authority);
 const snapshot=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[
  db.settings,db.normalRecords,db.vaultEnvelopes,db.revisions,db.mutationJournal,db.blobManifest],async()=>{
  checkBackupContext(ctx,authority);
  if(await readEpoch(db)!==ctx.policyEpoch||(await db.settings.get(DEVICE_ONLY))?.value!==false)throw new Error('POLICY_DENIED');
  const items:BackupInput[]=[],originals:{manifest:BlobManifest;policy:BackupInput['policy']}[]=[];let total=0;
  const graph:ArchiveGroup[]=[];
  try{
   for(const id of selected){
    const row=await db.normalRecords.get([ctx.profileId,id]);
    if(!row){
     const marker=await readPortableTombstone(db,ctx.profileId,id,'NORMAL');
     if(!marker)throw new Error('POLICY_DENIED');
     const entry=encodePortableTombstone(marker,'NORMAL');items.push(entry);total+=entry.bytes.length;
     if(items.length+originals.length>MAX_BACKUP_ENTRIES||total>MAX_BACKUP_BYTES-1024*1024)throw new Error('QUOTA');
     continue;
    }
    if(await db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first())throw new Error('POLICY_DENIED');
    const history=includeHistory?await db.revisions.where('[profileId+id]').equals([ctx.profileId,id]).limit(65).toArray():[];
    const refs=new Set([row.value,...history.map(h=>h.value)].flatMap(attachmentRefs));
    const manifests=(await db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).toArray()).filter(b=>includeHistory||refs.has(b.id));
    if(manifests.length!==refs.size||manifests.some(b=>b.partition!=='NORMAL'||b.state!=='COMMITTED'||!refs.has(b.id)))throw new Error('POLICY_DENIED');
    const value=normalArchive.parse({value:row.value,history:history.map(h=>h.value),
     blobs:manifests.map(b=>({id:b.id,revision:b.revision,checksum:b.checksum}))});
    graph.push(value);
    const policy=value.value.metadata.policy,scope=authority.scope(ctx);
    if(!permits(policy,false,'ciphertext-backup',scope)||
     value.history.some(h=>!permits(h.metadata.policy,false,'ciphertext-backup',scope)))throw new Error('POLICY_DENIED');
    const bytes=new TextEncoder().encode(JSON.stringify(value));total+=bytes.length;
    if(bytes.length>MAX_BACKUP_ENTRY||total>MAX_BACKUP_BYTES-1024*1024){bytes.fill(0);throw new Error('QUOTA');}
    items.push({id,revision:value.value.metadata.revision,kind:'record',bytes,policy,secret:false});
    for(const manifest of manifests){total+=manifest.bytes;if(total>MAX_BACKUP_BYTES-1024*1024||items.length+originals.length>=MAX_BACKUP_ENTRIES)throw new Error('QUOTA');originals.push({manifest,policy});}
   }
   validateArchiveGraph(graph,(policy,secret)=>permits(policy,secret,'ciphertext-backup',authority.scope(ctx)));
   checkBackupContext(ctx,authority);return {items,originals};
  }catch(e){for(const item of items)item.bytes.fill(0);throw e;}
 }));
 const entries=snapshot.items;
 try{
  for(const {manifest,policy} of snapshot.originals){
   checkBackupContext(ctx,authority);
   const bytes=await readBlob(db,manifest.backend,ctx.profileId,manifest.id,manifest.bytes);
   try{
    if(await digestBytes(bytes)!==manifest.checksum)throw new Error('BLOB_DAMAGED');
    entries.push({id:manifest.id,revision:manifest.revision,kind:'blob',bytes,policy,secret:false});
   }catch(e){bytes.fill(0);throw e;}
  }
  const blob=await createBackup({namespace,tier:'NORMAL',password,entries,vaultRecovery:null,
   scope:authority.scope(ctx),current:()=>!ctx.signal.aborted&&authority.current(ctx)&&performance.now()<ctx.deadline,
   allowSecretBackup:false});
  await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',db.settings,async()=>{
   checkBackupContext(ctx,authority);
   if(await readEpoch(db)!==ctx.policyEpoch||(await db.settings.get(DEVICE_ONLY))?.value!==false)throw new Error('STALE_OPERATION');
  }));
  return blob;
 }finally{for(const entry of entries)entry.bytes.fill(0);}
}
