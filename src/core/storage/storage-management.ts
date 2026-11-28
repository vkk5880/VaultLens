import type {KnowledgeDb} from './db';
import {DEVICE_ONLY} from './db';
import type {OperationContext} from '../contracts/runtime';
import {readEpoch} from './transactions';
import {withWriter} from './writer-lock';

export type ActivitySummary=Readonly<{outcome:'approved'|'denied'|'cancelled'|'failed';timestamp:number}>;
/** No operation IDs, destinations, categories, titles, text or protected record counts leave storage. */
export async function storageActivity(db:KnowledgeDb,ctx:OperationContext,current:()=>boolean){
 return withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[db.settings,db.audit],async()=>{
  if(ctx.purpose!=='retrieve'||!current()||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  const rows=await db.audit.where('profileId').equals(ctx.profileId).limit(1001).toArray();
  if(rows.length>1000)throw new Error('QUOTA');
  const activity:ActivitySummary[]=rows.filter(row=>['approved','denied','cancelled','failed'].includes(row.outcome)&&Number.isSafeInteger(row.timestamp)&&row.timestamp>=0)
   .sort((a,b)=>b.timestamp-a.timestamp).slice(0,20).map(({outcome,timestamp})=>({outcome,timestamp}));
  if(!current()||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  return activity;
 }));
}

/** Advisory update snapshot. Counts durable unfinished work, not stored drafts or completed receipts. */
export async function pendingWorkspaceWrites(db:KnowledgeDb,profileId:string){
 return db.transaction('r',[db.settings,db.mutationJournal,db.blobManifest,db.outbox,db.jobs,db.dirty],async()=>{
  const epoch=await readEpoch(db),strict=(await db.settings.get(DEVICE_ONLY))?.value===true;
  const pendingWrites=
   await db.mutationJournal.where('profileId').equals(profileId).filter(row=>row.state!=='CLEANED').count()+
   await db.blobManifest.where('profileId').equals(profileId).filter(row=>row.state==='STAGED').count()+
   await db.outbox.where('profileId').equals(profileId).filter(row=>row.state==='pending'||row.state==='uncertain').count()+
   await db.settings.where('key').startsWith('sync:cleanup:'+profileId+':').count()+
   await db.settings.where('key').startsWith('sync:revoke:'+profileId+':').count()+
   await db.jobs.where('profileId').equals(profileId).filter(row=>['QUEUED','PARSING','EXTRACTING','INDEXING','RETRY'].includes(row.stage)).count()+
   await db.dirty.where('profileId').equals(profileId).count();
  return {epoch,strict,pendingWrites};
 });
}
