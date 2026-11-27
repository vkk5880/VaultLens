import type { KnowledgeDb } from './db';
import type { OperationContext } from '../contracts/runtime';
import { readBlob,removeBlob } from './blob-backend';
import { digestBytes,readEpoch } from './transactions';
import { withWriter } from './writer-lock';

/** Maintenance is host-only. Never erase an original on checksum or storage failure. */
export async function recoverNormalBlob(db:KnowledgeDb,ctx:OperationContext,id:string,current:(ctx:OperationContext)=>boolean) {
 if(!current(ctx)||ctx.signal.aborted)throw new Error('POLICY_DENIED');
 return navigator.locks.request('vaultlens:blob:'+id,{mode:'exclusive',signal:ctx.signal},async()=>{
  const check=async()=>{if(!current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');};
  const manifest=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[db.settings,db.blobManifest,db.mutationJournal],async()=>{
   await check();return db.blobManifest.get([ctx.profileId,id]);
  }));
  if(!manifest||manifest.partition!=='NORMAL')return 'unavailable' as const;
  if(manifest.state==='STAGED'){
   // No live stage owner can hold the blob lock. A committed pointer never uses STAGED.
   await removeBlob(db,manifest.backend,ctx.profileId,id);
   await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[db.settings,db.blobManifest,db.mutationJournal],async()=>{
    await check();
    const row=await db.blobManifest.get([ctx.profileId,id]);
    if(row?.state==='STAGED'){
     await db.blobManifest.delete([ctx.profileId,id]);
     const journal=await db.mutationJournal.get([ctx.profileId,id]);
     if(journal?.kind==='blob'&&journal.state==='STAGED')await db.mutationJournal.put({...journal,state:'CLEANED'});
    }
   }));
   return 'staging-cleaned' as const;
  }
  try{
   const bytes=await readBlob(db,manifest.backend,ctx.profileId,id,manifest.bytes);
   if(await digestBytes(bytes)!==manifest.checksum)throw new Error('BLOB_DAMAGED');
   await check();return 'intact' as const;
  }catch{
   await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[db.settings,db.blobManifest,db.mutationJournal],async()=>{
    await check();
    const row=await db.blobManifest.get([ctx.profileId,id]);
    if(row?.state==='COMMITTED'&&row.checksum===manifest.checksum)await db.blobManifest.put({...row,state:'DAMAGED'});
   }));
   return 'damaged' as const;
  }
 });
}
