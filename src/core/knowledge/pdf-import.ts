import { z } from 'zod';
import type { OperationContext,OperationSnapshot } from '../contracts/runtime';
import type { KnowledgeRepository } from './repository';
import type { NormalBlobStore } from '../storage/blob-store';
import { documentFields } from '../storage/schema';
import { commitParsedDocument } from './parser-handoff';
import { packLocal,decodeResult,runLocalProcessing } from './local-processing';
const page=z.object({page:z.number().int().min(1).max(100),text:z.string().max(131072)}).strict();
export const pdfSelection=z.object({start:z.number().int().min(1).max(100),end:z.number().int().min(1).max(100)}).strict().refine(v=>v.start<=v.end);
export const pdfResult=z.object({hash:z.string().regex(/^[a-f0-9]{64}$/),parserVersion:z.literal(1),
 originalPages:z.number().int().min(1).max(100),pages:z.array(page).max(100),
 missing:z.array(z.number().int().min(1).max(100)).max(100),partial:z.boolean(),
 status:z.enum(['text','no-text','partial'])}).strict().refine(v=>
 v.pages.reduce((n,p)=>n+p.text.length,0)<=131072&&
 v.pages.every((p,i)=>p.page<=v.originalPages&&(i===0||p.page>v.pages[i-1]!.page))&&
 v.missing.every((p,i)=>p<=v.originalPages&&(i===0||p>v.missing[i-1]!)&&!v.pages.some(x=>x.page===p))&&
 v.partial===(v.pages.length!==v.originalPages)&&
 (v.status==='no-text'?!v.pages.some(p=>p.text.trim()):v.pages.some(p=>p.text.trim()))&&
 (v.status!=='partial'||v.partial));
export type PdfPreview=z.infer<typeof pdfResult>;
const prepared=new WeakMap<PdfPreview,{value:PdfPreview;profile:string;epoch:number;id:string;revision:number}>();
/** Normal canonical originals only; host runtime evidence must be checked before opening the worker. */
export async function previewPdf(repo:KnowledgeRepository,blobs:NormalBlobStore,ctx:OperationContext,
 current:()=>OperationSnapshot,recordId:string,expected:number,selection:unknown,runtimeReady:()=>boolean){
 if(!runtimeReady())throw new Error('MODEL_UNAVAILABLE');
 const selected=pdfSelection.parse(selection);
 const original=await repo.read(ctx,recordId);
 if(!original||original.metadata.kind!=='document'||original.metadata.revision!==expected||
  original.payload.mime!=='application/pdf'||!original.payload.hash)throw new Error('POLICY_DENIED');
 const fields=documentFields.parse(original.payload.fields),attachment=fields.attachmentIds[0];
 if(fields.attachmentIds.length!==1||!attachment)throw new Error('INVALID_INPUT');
 const authorized=async()=>{
  if(!runtimeReady())return false;
  const now=await repo.read(ctx,recordId);
  return !!now&&now.metadata.revision===expected&&now.payload.hash===original.payload.hash&&
   now.payload.mime==='application/pdf'&&documentFields.parse(now.payload.fields).attachmentIds[0]===attachment;
 };
 const result=await runLocalProcessing(ctx,current,authorized,()=>new Worker(new URL('../../workers/pdf.worker.ts',import.meta.url),{type:'module'}),
  async()=>packLocal(selected,await blobs.read(ctx,attachment)),30000);
 const value=pdfResult.parse(decodeResult(result));
 if(value.hash!==original.payload.hash||value.pages.some(p=>p.page<selected.start||p.page>selected.end)||
  value.missing.some(p=>p<selected.start||p>selected.end)||selected.end>value.originalPages||
  value.pages.length+value.missing.length!==selected.end-selected.start+1)throw new Error('INVALID_INPUT');
 prepared.set(value,{value:structuredClone(value),profile:ctx.profileId,epoch:ctx.policyEpoch,id:recordId,revision:expected});
 return value;
}
export async function acceptPdf(repo:KnowledgeRepository,ctx:OperationContext,recordId:string,expected:number,
 preview:PdfPreview,confirmed:boolean,confirmPartial:boolean){
 const entry=prepared.get(preview);
 if(!entry||entry.profile!==ctx.profileId||entry.epoch!==ctx.policyEpoch||entry.id!==recordId||entry.revision!==expected||
  JSON.stringify(preview)!==JSON.stringify(entry.value))throw new Error('POLICY_DENIED');
 const p=entry.value;
 if(!confirmed||p.status==='no-text'||(p.partial&&!confirmPartial))throw new Error('POLICY_DENIED');
 prepared.delete(preview);
 return commitParsedDocument(repo,ctx,{recordId,revision:expected,parserVersion:p.parserVersion,originalHash:p.hash,
  originalPages:p.originalPages,partial:p.partial,pages:p.pages},confirmPartial);
}
