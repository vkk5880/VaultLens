import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeRepository } from './repository';
import type { IndexJobs } from './index-jobs';
import { chunkText } from './chunking';
import { normalizedSourceText } from './provenance';
import { documentFields } from '../storage/schema';
import type { NormalRecord,ChunkRow } from '../storage/schema';
import type { Source } from '../contracts/domain';

/** Use normalized UTF-16 offsets, relative to the cited page when present. */
export async function recordChunks(record:NormalRecord):Promise<ChunkRow[]>{
 const meta=record.metadata;
 const parser=meta.kind==='document'?documentFields.parse(record.payload.fields).parser:undefined;
 const locators:Pick<Source,'page'|'extractionVersion'>[]=parser?parser.pages.map(p=>({page:p.page,extractionVersion:parser.version})):[{}];
 const rows:ChunkRow[]=[];
 for(const locator of locators){
  const text=normalizedSourceText(record,locator);
  // Empty PDF pages are valid, but produce no evidence chunks.
  if(text===null){
   if(parser?.pages.some(p=>p.page===locator.page&&p.start===p.end))continue;
   throw new Error('INVALID_INPUT');
  }
  const page=locator.page;
  const parserVersion=parser?.version??1;
  const key=JSON.stringify([meta.profileId,meta.id,meta.revision,parserVersion,page??null]);
  for(const chunk of await chunkText(text,key)){
   rows.push({profileId:meta.profileId,id:chunk.id,recordId:meta.id,revision:meta.revision,
    parserVersion,text:chunk.text,start:chunk.normalizedStart,end:chunk.normalizedEnd,
    ...(page===undefined?{}:{page})});
   if(rows.length>1000)throw new Error('INDEX_BUDGET');
  }
 }
 return rows;
}

/** Durable per-record materialization. The canonical repository is always the read authority. */
export async function indexRecord(repo:KnowledgeRepository,jobs:IndexJobs,ctx:OperationContext,id:string){
 const record=await repo.read(ctx,id);
 if(!record)return 'unavailable' as const;
 const job=await jobs.claim(ctx,id);
 if(!job)return 'not-claimed' as const;
 try{
  if(job.revision!==record.metadata.revision)throw new Error('STALE_OPERATION');
  await jobs.publish(ctx,job,await recordChunks(record));
  return 'ready' as const;
 }catch(error){
  if(!ctx.signal.aborted)await jobs.fail(ctx,job,error instanceof DOMException&&error.name==='QuotaExceededError').catch(()=>{});
  throw error;
 }
}
