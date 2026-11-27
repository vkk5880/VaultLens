import {z} from 'zod';
import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import type {NormalBlobStore} from '../storage/blob-store';
import type {OcrAssets} from './ocr';
import {attachmentSource} from './attachment-source';
import {decodeResult,packLocal,runLocalProcessing} from './local-processing';
export const DOCX='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const XLSX='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const cell=z.object({row:z.number().int().min(1).max(100000),column:z.number().int().min(1).max(256),value:z.string().max(1048576).nullable(),kind:z.enum(['string','number','boolean','formula-cache','formula-missing','error']),style:z.string().max(64).nullable()}).strict();
const output=z.discriminatedUnion('kind',[z.object({kind:z.literal('docx'),text:z.string().max(131072)}).strict(),z.object({kind:z.literal('xlsx'),dateSystem:z.enum(['1900','1904']),sheets:z.array(z.object({name:z.string().max(256),cells:z.array(cell).max(1000000)}).strict()).min(1).max(1000)}).strict()]);
export type OfficePreview=z.infer<typeof output>;
export async function readOfficeAttachment(repo:KnowledgeRepository,blobs:NormalBlobStore,ctx:OperationContext,current:()=>OperationSnapshot,ready:()=>boolean,id:string,revision:number,format:'docx'|'xlsx'){
 if(!ready())throw new Error('MODEL_UNAVAILABLE');
 const mime=format==='docx'?DOCX:XLSX,ref=await attachmentSource(repo,ctx,id,revision,mime);
 const check=async()=>ready()&&JSON.stringify(ref)===JSON.stringify(await attachmentSource(repo,ctx,id,revision,mime));
 const buffer=await runLocalProcessing(ctx,current,check,()=>new Worker(new URL('../../workers/office.worker.ts',import.meta.url),{type:'module'}),async()=>packLocal({format},await blobs.read(ctx,ref.attachment)),30000);
 return {ref,value:output.parse(decodeResult(buffer))};
}
/** Optional browser jobs share the parser lease and react to policy invalidation. */
export async function readOptionalMedia(repo:KnowledgeRepository,blobs:NormalBlobStore,ctx:OperationContext,ready:()=>boolean,id:string,revision:number,mime:'image/png'|'image/jpeg'|'video/mp4',assets?:OcrAssets){
 if(!ready()||!navigator.locks)throw new Error('MODEL_UNAVAILABLE');
 const ref=await attachmentSource(repo,ctx,id,revision,mime);
 return navigator.locks.request('vaultlens:local-processing',{mode:'exclusive',ifAvailable:true},async lock=>{
  if(!lock||ctx.signal.aborted||!ready())throw new Error('POLICY_DENIED');
  const controller=new AbortController(),channel=new BroadcastChannel('vaultlens:policy-invalidated');channel.onmessage=()=>controller.abort();
  const signal=AbortSignal.any([ctx.signal,controller.signal,AbortSignal.timeout(30000)]);
  try{
   const bytes=await blobs.read(ctx,ref.attachment);
   if(signal.aborted||!ready())throw new Error('CANCELLED');
   const result=mime==='video/mp4'?{kind:'video' as const,...await (await import('./video-import')).sampleLocalVideo(new Blob([new Uint8Array(bytes)],{type:mime}),ready,signal)}:
    {kind:'ocr' as const,...await (await import('./ocr')).recognizeLocalImage(bytes,mime,assets??(()=>{throw new Error('MODEL_UNAVAILABLE');})(),signal)};
   if(signal.aborted||!ready()||JSON.stringify(ref)!==JSON.stringify(await attachmentSource(repo,ctx,id,revision,mime)))throw new Error('STALE_OPERATION');
   await repo.assertEpoch(ctx);return {ref,result};
  }finally{controller.abort();channel.close();}
 });
}
