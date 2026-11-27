import type { KnowledgeDb } from '../storage/db';
import type { OperationContext } from '../contracts/runtime';
import { readEpoch } from '../storage/transactions';
import { withWriter } from '../storage/writer-lock';
import type { KnowledgeRepository } from './repository';
import type { JobRow,ChunkRow } from '../storage/schema';
import { INDEX_VERSION } from './index-schema';
import { validOffsets } from '../contracts/domain';
import { normalizedSourceText } from './provenance';
import { documentFields } from '../storage/schema';

export class IndexJobs {
 constructor(private readonly db:KnowledgeDb,private readonly current:(ctx:OperationContext)=>boolean,private readonly repo:KnowledgeRepository){}
 async claim(ctx:OperationContext,id:string,leaseMs=30000){
  if(!Number.isSafeInteger(leaseMs)||leaseMs<1000||leaseMs>60000)throw new Error('INVALID_INPUT');
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.jobs,this.db.dirty,this.db.settings],async()=>{
   if(!this.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
   const dirty=await this.db.dirty.get([ctx.profileId,id]);if(!dirty)return null;
   const jobId='index:'+id+':'+dirty.revision+':'+ctx.policyEpoch+':'+INDEX_VERSION;
   const previous=await this.db.jobs.get([ctx.profileId,jobId]);
   if(previous&&(previous.leaseUntil>Date.now()||(previous.stage!=='READY'&&previous.attempts>=3)||previous.stage==='FAILED'||previous.stage==='CANCELLED'))return null;
   const job={profileId:ctx.profileId,id:jobId,recordId:id,revision:dirty.revision,policyEpoch:ctx.policyEpoch,
     stage:'INDEXING',attempts:(previous?.stage==='READY'?0:previous?.attempts??0)+1,leaseUntil:Date.now()+leaseMs,claim:crypto.randomUUID()};
   await this.db.jobs.put(job);return job;
  }));
 }
 async publish(ctx:OperationContext,job:JobRow,chunks:readonly ChunkRow[]){
  if(chunks.length>1000||new Set(chunks.map(c=>c.id)).size!==chunks.length||chunks.some(c=>c.profileId!==ctx.profileId||c.recordId!==job.recordId||c.revision!==job.revision||c.text.length>131072||c.start<0||c.end<=c.start))throw new Error('INVALID_INPUT');
  chunks=chunks.map(chunk=>({...chunk}));
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
   this.db.settings,this.db.jobs,this.db.dirty,this.db.normalRecords,this.db.normalChunks,this.db.indexDocuments
  ],async()=>{
   if(!this.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
   const claimed=await this.db.jobs.get([ctx.profileId,job.id]);
   const dirty=await this.db.dirty.get([ctx.profileId,job.recordId]);
   const record=await this.db.normalRecords.get([ctx.profileId,job.recordId]);
   if(!claimed||claimed.claim!==job.claim||claimed.stage!=='INDEXING'||claimed.leaseUntil<=Date.now()||
    claimed.policyEpoch!==ctx.policyEpoch||!dirty||dirty.revision!==job.revision||!record||
    record.value.metadata.revision!==job.revision||!await this.repo.allowed(ctx,record.value.metadata,'read'))throw new Error('STALE_OPERATION');
   const parser=record.value.metadata.kind==='document'?documentFields.parse(record.value.payload.fields).parser:undefined;
   const texts=new Map<number|undefined,string|null>();
   for(const chunk of chunks){
    if(chunk.parserVersion!==(parser?.version??1)||(parser?(chunk.page===undefined):chunk.page!==undefined))throw new Error('INVALID_INPUT');
    if(!texts.has(chunk.page))texts.set(chunk.page,normalizedSourceText(record.value,parser?{page:chunk.page,extractionVersion:parser.version}:{}));
    const text=texts.get(chunk.page);
    if(text==null||!validOffsets(text,chunk.start,chunk.end)||text.slice(chunk.start,chunk.end)!==chunk.text)throw new Error('INVALID_INPUT');
   }
   await this.db.normalChunks.where('[profileId+recordId]').equals([ctx.profileId,job.recordId]).delete();
   if(chunks.length)await this.db.normalChunks.bulkAdd([...chunks]);
   await this.db.indexDocuments.put({profileId:ctx.profileId,id:job.recordId,revision:job.revision,
    policyVersion:record.value.metadata.policy.version,sequence:dirty.sequence,indexVersion:INDEX_VERSION,chunks:chunks.length});
   await this.db.dirty.delete([ctx.profileId,job.recordId]);
   await this.db.jobs.put({...claimed,stage:'READY',leaseUntil:0});
   if(!this.current(ctx)||ctx.signal.aborted)throw new Error('STALE_OPERATION');
  }));
 }
 async fail(ctx:OperationContext,job:JobRow,transient:boolean){
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.jobs],async()=>{
   if(!this.current(ctx)||ctx.signal.aborted||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
   const claimed=await this.db.jobs.get([ctx.profileId,job.id]);
   if(!claimed||claimed.claim!==job.claim||claimed.stage!=='INDEXING')throw new Error('STALE_OPERATION');
   const retry=transient&&claimed.attempts<3;
   await this.db.jobs.put({...claimed,stage:retry?'RETRY':'FAILED',leaseUntil:retry?Date.now()+1000*2**claimed.attempts:0});
  }));
 }
}
