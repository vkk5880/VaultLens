import type { KnowledgeDb } from '../storage/db';
import type { KnowledgeRepository } from './repository';
import type { OperationContext } from '../contracts/runtime';
import { withWriter } from '../storage/writer-lock';
import { readEpoch,nextSequence } from '../storage/transactions';
import { INDEX_VERSION } from './index-schema';

/** Bounded repair: canonical revisions are compared with derived manifests, not trusted as a global watermark. */
export async function reconcileIndex(db:KnowledgeDb,repo:KnowledgeRepository,ctx:OperationContext){
 const snapshot=await repo.scanLocal(ctx);
 return withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[
  db.settings,db.normalRecords,db.dirty,db.indexDocuments,db.normalChunks
 ],async()=>{
  if(await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  let queued=0;
  for(const record of snapshot.records){
   const meta=record.metadata;
   if(!await repo.allowed(ctx,meta,'read'))continue;
   const doc=await db.indexDocuments.get([ctx.profileId,meta.id]);
   const count=await db.normalChunks.where('[profileId+recordId]').equals([ctx.profileId,meta.id]).count();
   if(doc?.revision===meta.revision&&doc.policyVersion===meta.policy.version&&doc.indexVersion===INDEX_VERSION&&doc.chunks===count)continue;
   if(!await db.dirty.get([ctx.profileId,meta.id])){
    const sequence=await nextSequence(db,ctx.profileId);
    await db.dirty.put({profileId:ctx.profileId,id:meta.id,revision:meta.revision,sequence,policyEpoch:ctx.policyEpoch});
    queued++;
   }
  }
  await repo.assertEpoch(ctx);
  return {queued,partial:snapshot.partial};
 }));
}
