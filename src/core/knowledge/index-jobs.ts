import type { KnowledgeDb } from '../storage/db';
import type { OperationContext } from '../contracts/runtime';
import { readEpoch } from '../storage/transactions';
import { withWriter } from '../storage/writer-lock';

export class IndexJobs {
 constructor(private readonly db:KnowledgeDb,private readonly current:(ctx:OperationContext)=>boolean){}
 async claim(ctx:OperationContext,id:string,leaseMs=30000){
  if(!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>60000)throw new Error('INVALID_INPUT');
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.dirty,this.db.settings],async()=>{
   if(!this.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
   const dirty=await this.db.dirty.get([ctx.profileId,id]);if(!dirty)return null;
   const jobId='index:'+id+':'+dirty.revision+':'+ctx.policyEpoch;
   const previous=await this.db.jobs.get([ctx.profileId,jobId]);
   if(previous&&(previous.leaseUntil>Date.now()||previous.attempts>=3||previous.stage==='READY'))return null;
   const job={profileId:ctx.profileId,id:jobId,recordId:id,revision:dirty.revision,policyEpoch:ctx.policyEpoch,
     stage:'INDEXING',attempts:(previous?.attempts??0)+1,leaseUntil:Date.now()+leaseMs,claim:crypto.randomUUID()};
   await this.db.jobs.put(job);return job;
  }));
 }
}
