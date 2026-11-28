import {parsePortableTombstone,tombstoneConflict,restorePortableTombstone} from './backup-tombstones';
import {normalRecord} from './schema';
import type {NormalRecord} from './schema';
import type {KnowledgeDb} from './db';
import type {OperationContext} from '../contracts/runtime';
import {verifyBackup} from './restore';
import {normalArchive} from './backup-snapshot';
import {logicalBytes,reserveCanonicalBytes} from './canonical-budget';
import {readEpoch,bumpEpoch,nextSequence,digestBytes} from './transactions';
import {withWriter,notifyPolicyEpoch} from './writer-lock';
import {reserveBlob,CHUNK_BYTES} from './blob-journal';
import type {BlobManifest} from './schema';
import {validateArchiveGraph,rebindArchiveRecord} from './archive-graph';
import type {ArchiveGroup} from './archive-graph';
import {parseCanonicalJson} from './backup-format';

interface RestoreAuthority{
 current(ctx:OperationContext):boolean;
 approve(ctx:OperationContext,count:number,conflicts:number):Promise<boolean>;
}
function rebind(value:NormalRecord,profileId:string):NormalRecord{
 return normalRecord.parse(rebindArchiveRecord(value,profileId));
}
/** Verify and stage in RAM; one IDB transaction activates all independent Normal records or none.
 * Existing rows/tombstones are never overwritten; no silent merge or automatic sync.
 */
export async function restoreNormalBackup(db:KnowledgeDb,ctx:OperationContext,file:Blob,password:string,namespace:string,
 authority:RestoreAuthority):Promise<{count:number;tombstones:number;policyEpoch:number}>{
 const current=()=>ctx.purpose==='mutate'&&!ctx.signal.aborted&&performance.now()<ctx.deadline&&authority.current(ctx);
 if(!current())throw new Error('POLICY_DENIED');
 const backup=await verifyBackup(file,password,namespace,'NORMAL',current);
 try{
  const entries=new Map(backup.entries.map(e=>[e.metadata.id,e])),used=new Set<string>();
  const staged:{value:NormalRecord;history:NormalRecord[];blobs:{manifest:BlobManifest;bytes:Uint8Array}[]}[]=[],graph:ArchiveGroup[]=[];
  const tombstones:ReturnType<typeof parsePortableTombstone>[]=[];
  for(const entry of backup.entries){
   if(entry.metadata.kind==='tombstone'){tombstones.push(parsePortableTombstone(entry.metadata,entry.bytes));used.add(entry.metadata.id);continue;}
   if(entry.metadata.kind!=='record')continue;
   const archive=normalArchive.parse(parseCanonicalJson(entry.bytes)),m=archive.value.metadata;
   if(m.id!==entry.metadata.id||m.revision!==entry.metadata.revision)throw new Error('POLICY_DENIED');
   graph.push(archive);
   const value=rebind(archive.value,ctx.profileId),history=archive.history.map(h=>rebind(h,ctx.profileId));
   if(!history.some(h=>h.metadata.revision===value.metadata.revision))history.push(value);
   else if(!history.some(h=>h.metadata.revision===value.metadata.revision&&JSON.stringify(h)===JSON.stringify(value)))throw new Error('INVALID_INPUT');
   if(history.length>64)throw new Error('QUOTA');
   const blobs:{manifest:BlobManifest;bytes:Uint8Array}[]=[];
   for(const pointer of archive.blobs??[]){
    const blob=entries.get(pointer.id);
    if(!blob||blob.metadata.kind!=='blob'||blob.metadata.revision!==pointer.revision||used.has(pointer.id)||
     await digestBytes(blob.bytes)!==pointer.checksum)throw new Error('INVALID_INPUT');
    used.add(pointer.id);
    blobs.push({bytes:blob.bytes,manifest:{id:pointer.id,profileId:ctx.profileId,recordId:value.metadata.id,
     revision:pointer.revision,backend:'idb',bytes:blob.bytes.length,checksum:pointer.checksum,state:'COMMITTED',partition:'NORMAL'}});
   }
   used.add(entry.metadata.id);staged.push({value,history,blobs});
  }
  validateArchiveGraph(graph);
  if((!staged.length&&!tombstones.length)||used.size!==backup.entries.length)throw new Error('INVALID_INPUT');
  const tables=[db.settings,db.normalRecords,db.vaultEnvelopes,db.mutationJournal,db.revisions,db.dirty,db.blobManifest,db.blobChunks,db.reverseLineage];
  const check=async()=>{
   if(!current()||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
   let conflicts=0;
   for(const {value,blobs} of staged){
    const key:[string,string]=[ctx.profileId,value.metadata.id];
    if(await db.normalRecords.get(key)||await db.vaultEnvelopes.get(key)||
      await db.mutationJournal.where('[profileId+id]').equals(key).first()||
      await db.revisions.where('[profileId+id]').equals(key).first())conflicts++;
    for(const {manifest} of blobs)if(await db.blobManifest.get([ctx.profileId,manifest.id]))conflicts++;
   }
   for(const marker of tombstones)if(await tombstoneConflict(db,ctx.profileId,marker.id))conflicts++;
   return conflicts;
  };
  const conflicts=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',tables,check));
  if(!await authority.approve(ctx,staged.length+tombstones.length,conflicts)||conflicts||!current())throw new Error('CONFLICT');
  const result=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',tables,async()=>{
   if(await check())throw new Error('CONFLICT');
   if(await db.normalRecords.where('profileId').equals(ctx.profileId).count()+staged.length>10000)throw new Error('QUOTA');
   const size=staged.reduce((sum,{value,history})=>sum+logicalBytes(value)+history.reduce((n,h)=>n+logicalBytes(h),0),0);
   await reserveCanonicalBytes(db,ctx.profileId,size);
   const policyEpoch=await bumpEpoch(db,ctx.policyEpoch);
   for(const {value,history,blobs} of staged){
    const id=value.metadata.id;
    for(const {manifest,bytes} of blobs){
     await reserveBlob(db,manifest,64*1024*1024);
     const chunks:{profileId:string;id:string;offset:number;bytes:Uint8Array}[]=[];
     for(let offset=0;offset<bytes.length;offset+=CHUNK_BYTES)
      chunks.push({profileId:ctx.profileId,id:manifest.id,offset,bytes:bytes.slice(offset,offset+CHUNK_BYTES)});
     await db.blobChunks.bulkAdd(chunks);
    }
    await db.normalRecords.add({profileId:ctx.profileId,id,value,policyEpoch});
    for(const h of history)await db.revisions.add({profileId:ctx.profileId,id,revision:h.metadata.revision,value:h});
    for(const source of value.metadata.lineage)await db.reverseLineage.put({profileId:ctx.profileId,sourceId:source.id,sourceRevision:source.revision,targetId:id});
    await db.dirty.put({profileId:ctx.profileId,id,revision:value.metadata.revision,sequence:await nextSequence(db,ctx.profileId),policyEpoch});
   }
   for(const marker of tombstones)await restorePortableTombstone(db,ctx.profileId,marker);
   if(!current())throw new Error('STALE_OPERATION');
   return {count:staged.length,tombstones:tombstones.length,policyEpoch};
  }));
  notifyPolicyEpoch();return result;
 }finally{for(const entry of backup.entries)entry.bytes.fill(0);}
}
