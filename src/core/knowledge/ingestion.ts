import type { KnowledgeDb } from '../storage/db';
import type { OperationContext } from '../contracts/runtime';
import type { JobRow } from '../storage/schema';
import { readEpoch } from '../storage/transactions';
import { withWriter } from '../storage/writer-lock';
import type { KnowledgeRepository } from './repository';
import { identity, revision } from '../contracts/domain';

export const stages=['QUEUED','PARSING','EXTRACTING','INDEXING','READY','PARTIAL','FAILED','CANCELLED'] as const;
export type Stage=typeof stages[number];
const transitions:Record<Stage,readonly Stage[]>={
 QUEUED:['PARSING','CANCELLED','FAILED'],PARSING:['EXTRACTING','PARTIAL','FAILED','CANCELLED'],
 EXTRACTING:['INDEXING','PARTIAL','FAILED','CANCELLED'],INDEXING:['READY','PARTIAL','FAILED','CANCELLED'],
 READY:[],PARTIAL:[],FAILED:[],CANCELLED:[],
};
export function canTransition(from:Stage,to:Stage){return transitions[from].includes(to);}
const activeStage=(stage:string)=>['QUEUED','PARSING','EXTRACTING','INDEXING'].includes(stage);
const pendingIngestion=(job:JobRow)=>job.id.startsWith('ingest:')&&activeStage(job.stage);
export class IngestionJobs {
 constructor(private readonly db:KnowledgeDb,private readonly current:(ctx:OperationContext)=>boolean,private readonly repo:KnowledgeRepository){}
 private async check(ctx:OperationContext){
  if(!this.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
 }
 async enqueue(ctx:OperationContext,recordId:string,expected:number):Promise<JobRow>{
  identity.parse(recordId);revision.parse(expected);
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.settings,this.db.normalRecords],async()=>{
   await this.check(ctx);
   const row=await this.db.normalRecords.get([ctx.profileId,recordId]);
   if(!row||row.value.metadata.revision!==expected||!await this.repo.allowed(ctx,row.value.metadata,'read'))throw new Error('POLICY_DENIED');
   const id='ingest:'+recordId+':'+expected+':'+ctx.policyEpoch;
   const prior=await this.db.jobs.get([ctx.profileId,id]);
   if(prior)return prior;
   const job:JobRow={profileId:ctx.profileId,id,recordId,revision:expected,policyEpoch:ctx.policyEpoch,stage:'QUEUED',attempts:0,leaseUntil:0,claim:''};
   await this.db.jobs.add(job);return job;
  }));
 }
 async claim(ctx:OperationContext,id:string):Promise<JobRow|null>{
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.settings,this.db.normalRecords],async()=>{
   await this.check(ctx);
   const job=await this.db.jobs.get([ctx.profileId,id]);
   if(!job||job.policyEpoch!==ctx.policyEpoch||job.leaseUntil>Date.now()||!['QUEUED','PARSING','EXTRACTING','INDEXING'].includes(job.stage))return null;
   const row=await this.db.normalRecords.get([ctx.profileId,job.recordId]);
   if(!row||row.value.metadata.revision!==job.revision||!await this.repo.allowed(ctx,row.value.metadata,'read'))return null;
   if(job.attempts>=3){await this.db.jobs.put({...job,stage:'FAILED',leaseUntil:0});return null;}
   const claimed={...job,attempts:job.attempts+1,claim:crypto.randomUUID(),leaseUntil:Date.now()+60000};
   await this.db.jobs.put(claimed);return claimed;
  }));
 }
 /** Restart only canonical, currently authorized local text jobs; old epoch claims cannot publish. */
 async recoverPending(ctx:OperationContext,limit=32){
  if(!Number.isSafeInteger(limit)||limit<1||limit>32)throw new Error('INVALID_INPUT');
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.settings,this.db.normalRecords],async()=>{
   await this.check(ctx);
   const jobs=await this.db.jobs.where('profileId').equals(ctx.profileId)
    .filter(job=>pendingIngestion(job)&&(job.policyEpoch!==ctx.policyEpoch||job.leaseUntil<=Date.now())).limit(limit).toArray();
   const candidates=new Map<string,{id:string;revision:number}>();
   for(const job of jobs){
    const record=await this.db.normalRecords.get([ctx.profileId,job.recordId]);
    const eligible=!!record&&record.value.metadata.revision===job.revision&&await this.repo.allowed(ctx,record.value.metadata,'read');
    if(!eligible||job.policyEpoch!==ctx.policyEpoch){
     await this.db.jobs.put({...job,stage:'CANCELLED',claim:'',leaseUntil:0});
     if(!eligible)continue;
     // Publish the replacement before retiring the old claim in this same transaction.
     const id='ingest:'+job.recordId+':'+job.revision+':'+ctx.policyEpoch;
     if(!await this.db.jobs.get([ctx.profileId,id])){
      await this.db.jobs.add({profileId:ctx.profileId,id,recordId:job.recordId,revision:job.revision,
       policyEpoch:ctx.policyEpoch,stage:'QUEUED',attempts:0,leaseUntil:0,claim:''});
     }
    }
    candidates.set(job.recordId,{id:job.recordId,revision:job.revision});
   }
   await this.check(ctx);
   return [...candidates.values()];
  }));
 }
 async pendingCount(ctx:OperationContext){
  await this.check(ctx);
  const count=await this.db.jobs.where('profileId').equals(ctx.profileId).filter(pendingIngestion).count();
  await this.check(ctx);
  return count;
 }
 async cancel(ctx:OperationContext,id:string){
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.settings,this.db.normalRecords],async()=>{
   await this.check(ctx);
   const job=await this.db.jobs.get([ctx.profileId,id]);
   if(!job||job.policyEpoch!==ctx.policyEpoch||!stages.includes(job.stage as Stage)||!canTransition(job.stage as Stage,'CANCELLED'))throw new Error('STALE_OPERATION');
   const row=await this.db.normalRecords.get([ctx.profileId,job.recordId]);
   if(!row||row.value.metadata.revision!==job.revision||!await this.repo.allowed(ctx,row.value.metadata,'read'))throw new Error('POLICY_DENIED');
   await this.db.jobs.put({...job,stage:'CANCELLED',claim:'',leaseUntil:0});
  }));
 }
 async retry(ctx:OperationContext,job:JobRow,transient:boolean){
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.settings],async()=>{
   await this.check(ctx);
   const current=await this.db.jobs.get([ctx.profileId,job.id]);
   if(!current||current.claim!==job.claim||current.policyEpoch!==ctx.policyEpoch||!['QUEUED','PARSING','EXTRACTING','INDEXING'].includes(current.stage))throw new Error('STALE_OPERATION');
   const retry=transient&&current.attempts<3;
   await this.db.jobs.put({...current,stage:retry?current.stage:'FAILED',claim:'',leaseUntil:retry?Date.now()+1000*2**current.attempts:0});
  }));
 }
 async advance(ctx:OperationContext,id:string,claim:string,next:Stage):Promise<JobRow>{
   return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.settings,this.db.normalRecords,this.db.dirty],async()=>{
    if(!this.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch) throw new Error('STALE_OPERATION');
    const job=await this.db.jobs.get([ctx.profileId,id]);
    if(!job||job.claim!==claim||job.leaseUntil<=Date.now()||job.policyEpoch!==ctx.policyEpoch||!stages.includes(job.stage as Stage)||!canTransition(job.stage as Stage,next)) throw new Error('STALE_OPERATION');
    const record=await this.db.normalRecords.get([ctx.profileId,job.recordId]);
    if(!record||record.value.metadata.revision!==job.revision||record.value.metadata.state!=='active'||!await this.repo.allowed(ctx,record.value.metadata,'read')) throw new Error('STALE_OPERATION');
    if(next==='READY'&&await this.db.dirty.get([ctx.profileId,job.recordId])) throw new Error('INDEX_PENDING');
    const result={...job,stage:next,leaseUntil:transitions[next].length?Date.now()+60000:0};
    await this.db.jobs.put(result);return result;
   }));
 }
}
