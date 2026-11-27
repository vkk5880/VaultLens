import type { KnowledgeDb } from '../storage/db';
import type { OperationContext } from '../contracts/runtime';
import { descendants,currentLineage } from './lineage';
import { readEpoch } from '../storage/transactions';
import { withWriter } from '../storage/writer-lock';

/** Internal maintenance contract. Cross-group caches and encrypted lifecycle must acknowledge separately. */
export interface CleanupParticipants {
 current(ctx:OperationContext):boolean;
 purgeExternal(ctx:OperationContext,ids:readonly string[]):Promise<boolean>;
}
/** Delete only inaccessible Normal rows; the durable fence precedes all async work. */
export async function purgeDeleted(db:KnowledgeDb,ctx:OperationContext,operationId:string,participants:CleanupParticipants) {
 const check=async()=>{
   if(!participants.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
 };
 const collect=async(rootId:string,kind:'delete'|'edit')=>{
   const ids=await descendants(db,ctx.profileId,rootId),inaccessible:string[]=[];
   for(const id of ids){
    if(kind==='edit'&&id===rootId)continue;
    const row=await db.normalRecords.get([ctx.profileId,id]);
    if(!row||!await currentLineage(db,row.value.metadata))inaccessible.push(id);
   }
   return inaccessible;
 };
 const targets=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[db.settings,db.mutationJournal,db.normalRecords,db.reverseLineage],async()=>{
   await check();
   const journal=await db.mutationJournal.get([ctx.profileId,operationId]);
   if(!journal||(journal.kind!=='delete'&&journal.kind!=='edit'))throw new Error('POLICY_DENIED');
   if(journal.state==='CLEANED')return null;
   if(journal.state!=='FENCED')throw new Error('CLEANUP_PENDING');
   const root=await db.normalRecords.get([ctx.profileId,journal.id]);
   if(!root||root.value.metadata.revision<journal.revision||
    (journal.kind==='delete'&&root.value.metadata.state!=='deleted')||
    (journal.kind==='edit'&&root.value.metadata.state!=='active'))throw new Error('STALE_OPERATION');
   return collect(journal.id,journal.kind);
 }));
 if(targets===null)return 'cleaned' as const;
 // Close workers, purge blob/index/cache copies, and verify that the lifecycle participants actually completed.
 // Missing participants never count as success; the fenced canonical rows remain inaccessible.
 if(!await participants.purgeExternal(ctx,targets))return 'pending' as const;
 return withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[
   db.settings,db.mutationJournal,db.normalRecords,db.revisions,db.normalChunks,db.jobs,db.reverseLineage,db.dirty,db.blobManifest,db.drafts,db.proposals,db.localSummaries,db.indexDocuments,db.chatMessages,db.chatThreads,db.datasetManifest,db.normalVectors,
 ],async()=>{
   await check();
   const journal=await db.mutationJournal.get([ctx.profileId,operationId]);
   if(!journal||(journal.kind!=='delete'&&journal.kind!=='edit')||journal.state!=='FENCED')throw new Error('STALE_OPERATION');
   const now=await collect(journal.id,journal.kind);
   if(now.length!==targets.length||now.some(id=>!targets.includes(id)))return 'pending' as const;
   for(const id of targets){
     const record=await db.normalRecords.get([ctx.profileId,id]);
     if(record&&await currentLineage(db,record.value.metadata))return 'pending' as const;
     if(await db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).first())return 'pending' as const;
   }
   for(const id of targets){
     await db.drafts.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.proposals.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.localSummaries.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.normalVectors.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.indexDocuments.delete([ctx.profileId,id]);
     await db.chatMessages.delete([ctx.profileId,id]);
     await db.chatThreads.delete([ctx.profileId,id]);
     await db.datasetManifest.delete([ctx.profileId,id]);
     await db.normalChunks.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.jobs.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.revisions.where('[profileId+id]').equals([ctx.profileId,id]).delete();
     await db.reverseLineage.where('[profileId+targetId]').equals([ctx.profileId,id]).delete();
     await db.reverseLineage.where('[profileId+sourceId]').equals([ctx.profileId,id]).delete();
     await db.dirty.delete([ctx.profileId,id]);
     await db.normalRecords.delete([ctx.profileId,id]);
     // Descendant tombstones prevent reuse of a purged identity.
     if(id!==journal.id)await db.mutationJournal.add({profileId:ctx.profileId,operationId:crypto.randomUUID(),id,state:'CLEANED',kind:'delete',revision:journal.revision});
   }
   await db.mutationJournal.put({...journal,state:'CLEANED'});
   return 'cleaned' as const;
 }));
}
