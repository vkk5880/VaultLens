import type { KnowledgeDb } from '../storage/db';
import type { OperationContext } from '../contracts/runtime';
import { descendants,currentLineage } from './lineage';
import { readEpoch,nextSequence } from '../storage/transactions';
import {logicalBytes,releaseCanonicalBytes} from '../storage/canonical-budget';
import { withWriter } from '../storage/writer-lock';
import {fenceSyncOutbox} from '../sync/cleanup-intent';
import {readTransitionGroup,groupKey,ownerKey} from './transition-group';

/** Internal maintenance contract. Cross-group caches and encrypted lifecycle must acknowledge separately. */
export interface CleanupParticipants {
 current(ctx:OperationContext):boolean;
 purgeExternal(ctx:OperationContext,ids:readonly string[]):Promise<boolean>;
}
/** Delete only inaccessible Normal rows; the durable fence precedes all async work. */
export async function purgeDeleted(db:KnowledgeDb,ctx:OperationContext,operationId:string,participants:CleanupParticipants,transition?:Readonly<{targetStorage:'NORMAL'|'VAULT';revision:number}>) {
 const check=async()=>{
   if(!participants.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
 };
 const collect=async(rootId:string,kind:'delete'|'edit'|'transition')=>{
   const ids=await descendants(db,ctx.profileId,rootId),inaccessible:string[]=[];
   for(const id of ids){
    if((kind==='edit'||(kind==='transition'&&transition?.targetStorage==='NORMAL'))&&id===rootId)continue;
    const row=await db.normalRecords.get([ctx.profileId,id]);
    if(!row||!await currentLineage(db,row.value.metadata))inaccessible.push(id);
   }
   return inaccessible;
 };
 const validateJournal=async()=>{
   const journal=await db.mutationJournal.get([ctx.profileId,operationId]);
   if(!journal||(!transition&&journal.kind!=='delete'&&journal.kind!=='edit')||(transition&&journal.kind!=='transition'))throw new Error('POLICY_DENIED');
   if(journal.state==='CLEANED')return journal;
   if(journal.state!==(transition?'COMMITTED':'FENCED'))throw new Error('CLEANUP_PENDING');
   const root=await db.normalRecords.get([ctx.profileId,journal.id]);
   if(transition){
    if(journal.revision!==transition.revision)throw new Error('STALE_OPERATION');
    if(transition.targetStorage==='VAULT'){
     const envelope=await db.vaultEnvelopes.get([ctx.profileId,journal.id]);
     if(!envelope||envelope.revision!==journal.revision||(root&&root.value.metadata.state==='active'))throw new Error('CLEANUP_PENDING');
    }else if(!root||root.value.metadata.revision!==journal.revision||root.value.metadata.state!=='active')throw new Error('STALE_OPERATION');
   }else if(!root||root.value.metadata.revision<journal.revision||
    (journal.kind==='delete'&&root.value.metadata.state!=='deleted')||
    (journal.kind==='edit'&&root.value.metadata.state!=='active'))throw new Error('STALE_OPERATION');
   return journal;
 };
 const targets=await withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[db.settings,db.mutationJournal,db.normalRecords,db.reverseLineage,db.vaultEnvelopes],async()=>{
   await check();
   const earlier=await db.mutationJournal.get([ctx.profileId,operationId]);
   if(!transition&&earlier?.kind==='edit'&&earlier.state==='FENCED'&&!await db.normalRecords.get([ctx.profileId,earlier.id])){
    const tombstone=await db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,earlier.id])
     .filter(row=>row.kind==='delete'&&row.state==='CLEANED').first();
    if(tombstone){await db.mutationJournal.put({...earlier,state:'CLEANED'});await check();return null;}
   }
   const journal=await validateJournal();
   if(journal.state==='CLEANED')return null;
   return collect(journal.id,journal.kind as 'delete'|'edit'|'transition');
 }));
 if(targets===null)return 'cleaned' as const;
 // Close workers, purge blob/index/cache copies, and verify that the lifecycle participants actually completed.
 // Missing participants never count as success; the fenced canonical rows remain inaccessible.
 if(!await participants.purgeExternal(ctx,targets))return 'pending' as const;
 return withWriter(ctx.profileId,ctx.signal,()=>db.transaction('rw',[
   db.settings,db.mutationJournal,db.normalRecords,db.revisions,db.normalChunks,db.jobs,db.reverseLineage,db.dirty,db.blobManifest,db.drafts,db.proposals,db.localSummaries,db.indexDocuments,db.chatMessages,db.chatThreads,db.datasetManifest,db.normalVectors,db.vaultEnvelopes,db.outbox,
 ],async()=>{
   await check();
   const journal=await validateJournal();
   if(journal.state==='CLEANED')return 'cleaned' as const;
   const group=transition?.targetStorage==='VAULT'?await readTransitionGroup(db,ctx.profileId,operationId):null;
   const now=await collect(journal.id,journal.kind as 'delete'|'edit'|'transition');
   if(group){
    if(group.root!==operationId||group.entries.length!==now.length||group.entries.some(e=>!now.includes(e.id)))return 'pending' as const;
    for(const entry of group.entries){
     const j=await db.mutationJournal.get([ctx.profileId,entry.operationId]),sealed=await db.vaultEnvelopes.get([ctx.profileId,entry.id]);
     if(j?.state!=='COMMITTED'||j.id!==entry.id||j.revision!==entry.revision||sealed?.revision!==entry.revision)return 'pending' as const;
    }
   }
   if(now.length!==targets.length||now.some(id=>!targets.includes(id)))return 'pending' as const;
   for(const id of targets){
     const record=await db.normalRecords.get([ctx.profileId,id]);
     if(record&&await currentLineage(db,record.value.metadata))return 'pending' as const;
     if(await db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).filter(m=>m.partition==='NORMAL').first())return 'pending' as const;
   }
   let released=0;
   for(const id of targets){
     const current=await db.normalRecords.get([ctx.profileId,id]);
     if(current)released+=logicalBytes(current.value);
     await db.revisions.where('[profileId+id]').equals([ctx.profileId,id]).each(row=>{released+=logicalBytes(row.value);});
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
     await fenceSyncOutbox(db,ctx.profileId,id,'NORMAL');
     await db.normalRecords.delete([ctx.profileId,id]);
     // A completed purge subsumes older local edit/delete journals for the same erased identity.
     const pending=await db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id])
      .filter(row=>row.state==='FENCED'&&(row.kind==='edit'||row.kind==='delete')).toArray();
     for(const entry of pending)await db.mutationJournal.put({...entry,state:'CLEANED'});
     // Descendant tombstones prevent reuse of a purged identity.
     if(id!==journal.id&&!group?.entries.some(e=>e.id===id))await db.mutationJournal.add({profileId:ctx.profileId,operationId:crypto.randomUUID(),id,state:'CLEANED',kind:'delete',revision:journal.revision});
   }
   await releaseCanonicalBytes(db,ctx.profileId,released);
   if(transition?.targetStorage==='NORMAL'){
     const id=journal.id;
     await db.normalChunks.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.normalVectors.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.localSummaries.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.drafts.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.proposals.where('[profileId+recordId]').equals([ctx.profileId,id]).delete();
     await db.indexDocuments.delete([ctx.profileId,id]);
     const sequence=await nextSequence(db,ctx.profileId);
     await db.dirty.put({profileId:ctx.profileId,id,revision:journal.revision,sequence,policyEpoch:ctx.policyEpoch});
   }
   if(group){
    for(const entry of group.entries){
     const j=await db.mutationJournal.get([ctx.profileId,entry.operationId]);
     if(!j)throw new Error('CLEANUP_PENDING');
     await db.mutationJournal.put({...j,state:'CLEANED'});
     await db.settings.delete(ownerKey(ctx.profileId,entry.operationId));
    }
    await db.settings.delete(groupKey(ctx.profileId,group.root));
   }
   await db.mutationJournal.put({...journal,state:'CLEANED'});
   await check();
   return 'cleaned' as const;
 }));
}
