import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeRepository } from './repository';
import type { IndexJobs } from './index-jobs';
import { chunkText } from './chunking';
import { recordText } from './fallback-index';

/** Durable per-record materialization. The canonical repository is always the read authority. */
export async function indexRecord(repo:KnowledgeRepository,jobs:IndexJobs,ctx:OperationContext,id:string){
 const record=await repo.read(ctx,id);
 if(!record)return 'unavailable' as const;
 const job=await jobs.claim(ctx,id);
 if(!job)return 'not-claimed' as const;
 try{
  const chunks=await chunkText(recordText(record),JSON.stringify([ctx.profileId,id,job.revision,1]));
  await jobs.publish(ctx,job,chunks.map(chunk=>({profileId:ctx.profileId,id:chunk.id,recordId:id,
   revision:job.revision,parserVersion:1,text:chunk.text,start:chunk.start,end:chunk.end})));
  return 'ready' as const;
 }catch(error){
  if(!ctx.signal.aborted)await jobs.fail(ctx,job,error instanceof DOMException&&error.name==='QuotaExceededError').catch(()=>{});
  throw error;
 }
}
