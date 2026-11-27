import type {KnowledgeDb} from './db';
import type {OperationContext} from '../contracts/runtime';
import {removeBlob} from './blob-backend';
import {readEpoch} from './transactions';
import {withWriter} from './writer-lock';
import {currentLineage} from '../knowledge/lineage';

/** Only fenced, inaccessible Normal records. A blob lock excludes an active staging owner. */
export async function purgeRecordBlobs(db:KnowledgeDb,ctx:OperationContext,id:string,current:(ctx:OperationContext)=>boolean){
 const check=async()=>{
  if(!current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  const row=await db.normalRecords.get([ctx.profileId,id]);
  if(row&&await currentLineage(db,row.value.metadata))throw new Error('POLICY_DENIED');
 };
 const manifests=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[db.settings,db.normalRecords,db.blobManifest,db.mutationJournal],async()=>{
  await check();return db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).filter(m=>m.partition==='NORMAL').toArray();
 }));
 for(const manifest of manifests){
  if(manifest.partition!=='NORMAL')return false;
  await navigator.locks.request('vaultlens:blob:'+manifest.id,{mode:'exclusive',signal:ctx.signal},async()=>{
   await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[db.settings,db.normalRecords,db.blobManifest,db.mutationJournal],async()=>{
    await check();const row=await db.blobManifest.get([ctx.profileId,manifest.id]);
    if(!row||row.recordId!==id||row.checksum!==manifest.checksum||row.partition!=='NORMAL')throw new Error('STALE_OPERATION');
   }));
   // Each allocation is unique to its source; shared allocations must first gain explicit reference accounting.
   await removeBlob(db,manifest.backend,ctx.profileId,manifest.id);
   await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[db.settings,db.normalRecords,db.blobManifest,db.mutationJournal],async()=>{
    await check();const row=await db.blobManifest.get([ctx.profileId,manifest.id]);
    if(row?.recordId===id&&row.checksum===manifest.checksum){
     await db.blobManifest.delete([ctx.profileId,manifest.id]);
     const journal=await db.mutationJournal.get([ctx.profileId,manifest.id]);
     if(journal?.kind==='blob')await db.mutationJournal.put({...journal,state:'CLEANED'});
    }
   }));
  });
 }
 return true;
}
