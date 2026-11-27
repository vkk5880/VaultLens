import type { KnowledgeDb } from '../storage/db';
import type { OperationContext } from '../contracts/runtime';
import type { JobRow } from '../storage/schema';
import { readEpoch } from '../storage/transactions';
import { withWriter } from '../storage/writer-lock';

export const stages=['QUEUED','PARSING','EXTRACTING','INDEXING','READY','PARTIAL','FAILED','CANCELLED'] as const;
export type Stage=typeof stages[number];
const transitions:Record<Stage,readonly Stage[]>={
 QUEUED:['PARSING','CANCELLED','FAILED'],PARSING:['EXTRACTING','PARTIAL','FAILED','CANCELLED'],
 EXTRACTING:['INDEXING','PARTIAL','FAILED','CANCELLED'],INDEXING:['READY','PARTIAL','FAILED','CANCELLED'],
 READY:[],PARTIAL:[],FAILED:[],CANCELLED:[],
};
export function canTransition(from:Stage,to:Stage){return transitions[from].includes(to);}
export class IngestionJobs {
 constructor(private readonly db:KnowledgeDb,private readonly current:(ctx:OperationContext)=>boolean){}
 async advance(ctx:OperationContext,id:string,claim:string,next:Stage):Promise<JobRow>{
   return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.settings,this.db.normalRecords,this.db.dirty],async()=>{
    if(!this.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch) throw new Error('STALE_OPERATION');
    const job=await this.db.jobs.get([ctx.profileId,id]);
    if(!job||job.claim!==claim||job.leaseUntil<=Date.now()||job.policyEpoch!==ctx.policyEpoch||!stages.includes(job.stage as Stage)||!canTransition(job.stage as Stage,next)) throw new Error('STALE_OPERATION');
    const record=await this.db.normalRecords.get([ctx.profileId,job.recordId]);
    if(!record||record.value.metadata.revision!==job.revision||record.value.metadata.state!=='active') throw new Error('STALE_OPERATION');
    if(next==='READY'&&await this.db.dirty.get([ctx.profileId,job.recordId])) throw new Error('INDEX_PENDING');
    const result={...job,stage:next};
    await this.db.jobs.put(result);return result;
   }));
 }
}
