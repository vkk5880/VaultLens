import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeRepository } from './repository';
import type { IngestionJobs } from './ingestion';
import type { IndexJobs } from './index-jobs';
import { indexRecord } from './indexing';

/** Manual text is already canonical before enrichment. No model call is required for lexical indexing. */
export async function ingestSavedText(repo:KnowledgeRepository,ingestion:IngestionJobs,index:IndexJobs,ctx:OperationContext,id:string,revision:number){
 const queued=await ingestion.enqueue(ctx,id,revision);
 const job=await ingestion.claim(ctx,queued.id);
 if(!job)return queued.stage;
 try{
  let stage=job.stage;
  if(stage==='QUEUED')stage=(await ingestion.advance(ctx,job.id,job.claim,'PARSING')).stage;
  if(stage==='PARSING')stage=(await ingestion.advance(ctx,job.id,job.claim,'EXTRACTING')).stage;
  if(stage==='EXTRACTING')stage=(await ingestion.advance(ctx,job.id,job.claim,'INDEXING')).stage;
  if(stage!=='INDEXING')throw new Error('STALE_OPERATION');
  const status=await indexRecord(repo,index,ctx,id);
  if(status==='unavailable')return (await ingestion.advance(ctx,job.id,job.claim,'PARTIAL')).stage;
  // READY is guarded by the durable dirty ledger, even if another claimant completed indexing.
  return (await ingestion.advance(ctx,job.id,job.claim,'READY')).stage;
 }catch(error){
  if(!ctx.signal.aborted)await ingestion.retry(ctx,job,error instanceof DOMException&&error.name==='QuotaExceededError').catch(()=>{});
  throw error;
 }
}
