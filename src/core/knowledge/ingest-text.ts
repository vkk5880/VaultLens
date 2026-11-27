import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeRepository } from './repository';
import type { IngestionJobs } from './ingestion';
import type { IndexJobs } from './index-jobs';
import { indexRecord } from './indexing';
import type {MemoryProposals} from './proposals';
import {extractionSchema} from './extraction';
import {recordText} from './fallback-index';
import type {Capability} from '../contracts/capabilities';
import {canUse} from '../contracts/capabilities';

export interface LocalEnrichment {
 capability:()=>Capability|undefined;
 proposals:MemoryProposals;
 extract:(ctx:OperationContext,input:Readonly<{text:string;mode:'ONLY_ON_DEVICE'}>)=>Promise<{observedSource:'ON_DEVICE'|'IN_CLOUD'|'UNKNOWN';value:unknown}>;
}
/** Manual text is already canonical before enrichment. No model call is required for lexical indexing. */
export async function ingestSavedText(repo:KnowledgeRepository,ingestion:IngestionJobs,index:IndexJobs,ctx:OperationContext,id:string,revision:number,enrichment?:LocalEnrichment){
 const queued=await ingestion.enqueue(ctx,id,revision);
 const job=await ingestion.claim(ctx,queued.id);
 if(!job)return queued.stage;
 try{
  let stage=job.stage;
  if(stage==='QUEUED')stage=(await ingestion.advance(ctx,job.id,job.claim,'PARSING')).stage;
  if(stage==='PARSING')stage=(await ingestion.advance(ctx,job.id,job.claim,'EXTRACTING')).stage;
  let extractionIncomplete=false;
  if(stage==='EXTRACTING'&&enrichment){
   const original=await repo.read(ctx,id);
   if(!original||original.metadata.revision!==revision)throw new Error('STALE_OPERATION');
   if(!canUse('localStructured',enrichment.capability(),true))extractionIncomplete=true;
   else{
    try{
     const result=await enrichment.extract(ctx,{text:recordText(original),mode:'ONLY_ON_DEVICE'});
     if(result.observedSource!=='ON_DEVICE')throw new Error('POLICY_DENIED');
     const proposed=extractionSchema.parse(result.value);
     await repo.assertEpoch(ctx);
     await enrichment.proposals.save(ctx,{id:ctx.operationId,operationId:ctx.operationId,
      source:{id,profileId:ctx.profileId,revision,policyVersion:original.metadata.policy.version},
      expectedRevision:revision,proposed,expiresAt:new Date(Date.now()+3600000).toISOString(),status:'pending'});
    }catch{await repo.assertEpoch(ctx);extractionIncomplete=true;}
   }
  }
  if(stage==='EXTRACTING')stage=(await ingestion.advance(ctx,job.id,job.claim,'INDEXING')).stage;
  if(stage!=='INDEXING')throw new Error('STALE_OPERATION');
  const status=await indexRecord(repo,index,ctx,id);
  if(status==='unavailable')return (await ingestion.advance(ctx,job.id,job.claim,'PARTIAL')).stage;
  // READY is guarded by the durable dirty ledger, even if another claimant completed indexing.
  return (await ingestion.advance(ctx,job.id,job.claim,extractionIncomplete?'PARTIAL':'READY')).stage;
 }catch(error){
  if(!ctx.signal.aborted){
   const transient=(error instanceof DOMException&&['QuotaExceededError','AbortError','UnknownError'].includes(error.name))||
    (error instanceof Error&&error.message==='INDEX_PENDING');
   await ingestion.retry(ctx,job,transient).catch(()=>{});
  }
  throw error;
 }
}
