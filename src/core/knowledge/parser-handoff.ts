import {z} from 'zod';
import {identity,revision} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import {documentFields,normalRecord} from '../storage/schema';
import {normalizeWithSpans} from './chunking';
const handoff=z.object({recordId:identity,revision,parserVersion:revision,originalHash:z.string().regex(/^[a-f0-9]{64}$/),
 originalPages:z.number().int().min(1).max(100000),partial:z.boolean(),
 pages:z.array(z.object({page:z.number().int().min(1).max(100),text:z.string().max(131072)}).strict()).min(1).max(100),
}).strict();

/** Group 05 supplies a locally parsed, validated immutable source. Never reads URLs or arbitrary files. */
export async function commitParsedDocument(repo:KnowledgeRepository,ctx:OperationContext,input:unknown,confirmPartial:boolean){
 const parsed=handoff.parse(input);
 if(parsed.pages.reduce((total,page)=>total+page.text.length,0)>262144)throw new Error('QUOTA');
 if(parsed.partial&&!confirmPartial)throw new Error('POLICY_DENIED');
 const original=await repo.read(ctx,parsed.recordId);
 if(!original||original.metadata.kind!=='document'||original.metadata.revision!==parsed.revision||original.payload.hash!==parsed.originalHash)throw new Error('STALE_OPERATION');
 const old=documentFields.parse(original.payload.fields);
 if(old.attachmentIds.length!==1)throw new Error('POLICY_DENIED');
 let text='';const pages:{page:number;start:number;end:number}[]=[];
 for(const page of parsed.pages){
  const normalized=normalizeWithSpans(page.text).text;
  if(text.length)text+='\n\n';
  const start=text.length;text+=normalized;
  if(text.length>131072)throw new Error('QUOTA');
  pages.push({page:page.page,start,end:text.length});
 }
 const fields=documentFields.parse({...old,text,parser:{version:parsed.parserVersion,pages,partial:parsed.partial,originalPages:parsed.originalPages}});
 return repo.save(ctx,normalRecord.parse({...original,metadata:{...original.metadata,revision:parsed.revision+1,updatedAt:new Date().toISOString()},payload:{...original.payload,fields}}),parsed.revision,undefined,undefined,parsed.originalHash);
}
