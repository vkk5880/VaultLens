import type {KnowledgeDb} from '../storage/db';
import type {KnowledgeRepository} from './repository';
import type {OperationContext} from '../contracts/runtime';
import {NormalBlobStore} from '../storage/blob-store';
import {DatasetStore} from '../storage/dataset-store';
import {AnalyticsClient,sliceWorkbookSheetPage,validateSheetPageBounds} from './analytics-client';
import type {DatasetOptions,DatasetPage,WorkbookSheetPage} from './analytics-client';
import type {DatasetManifest} from './dataset';
import {attachmentSource} from './attachment-source';
import {inspectImage} from './attachment-policy';
import {importText} from './text-import';
import type {TextMime} from './text-import';
import {commitParsedDocument} from './parser-handoff';
import {previewPdf,acceptPdf} from './pdf-import';
import type {PdfPreview} from './pdf-import';
import {IMPORT_BYTES,packLocal,decodeResult,runLocalProcessing} from './local-processing';
import {z} from 'zod';
import {DOCX,XLSX,readOfficeAttachment,readOptionalMedia} from './optional-attachment';
import type {OcrAssets} from './ocr';

export type AttachmentFeature='original'|'pdf'|'analytics'|'image'|'office'|'ocr'|'video';
export interface AttachmentRelease{current(feature:AttachmentFeature):boolean;ocrAssets?:OcrAssets}
const types:Readonly<Record<string,string>>=Object.freeze({txt:'text/plain',md:'text/markdown',json:'application/json',
 pdf:'application/pdf',csv:'text/csv',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',docx:DOCX,xlsx:XLSX,mp4:'video/mp4'});
const textMimes=['text/plain','text/markdown','application/json'];
const headerSchema=z.object({header:z.array(z.string().max(1024)).min(1).max(256),rows:z.number().int().min(0).max(100000),
 rejected:z.array(z.number().int().min(2).max(100001)).max(100000)}).strict();
export type CsvHeader=z.infer<typeof headerSchema>;
export class AttachmentWorkspace{
 readonly analytics:AnalyticsClient;
 private readonly blobs:NormalBlobStore;
 private readonly optionalPreviews=new WeakMap<object,{value:object;text:string;hash:string;id:string;revision:number;epoch:number;feature:'office'|'ocr'}>();
 private readonly textPreviews=new WeakMap<object,{value:Awaited<ReturnType<typeof importText>>;id:string;revision:number;epoch:number}>();
 constructor(db:KnowledgeDb,private readonly repo:KnowledgeRepository,private readonly active:(ctx:OperationContext)=>boolean,
  private readonly release:AttachmentRelease|undefined){
  this.blobs=new NormalBlobStore(db,{current:active,allows:(ctx,meta,op,effective)=>active(ctx)&&
   meta.state==='active'&&meta.profileId===ctx.profileId&&effective.storage==='NORMAL'&&
   (op==='read'||ctx.purpose==='mutate')},'idb',64*1024*1024);
  this.analytics=new AnalyticsClient(repo,this.blobs,ctx=>this.snapshot(ctx),()=>this.available('analytics'),new DatasetStore(db,repo));
 }
 available(feature:AttachmentFeature){return this.release?.current(feature)===true;}
 private snapshot(ctx:OperationContext){if(!this.active(ctx))throw new Error('STALE_OPERATION');return ctx;}
 private async check(ctx:OperationContext,feature:AttachmentFeature){
  if(!this.available(feature))throw new Error('MODEL_UNAVAILABLE');await this.repo.assertEpoch(ctx);
 }
 async attach(ctx:OperationContext,id:string,revision:number,file:File){
  await this.check(ctx,'original');
  const record=await this.repo.read(ctx,id);
  if(!record||record.metadata.kind!=='document'||record.metadata.revision!==revision||record.payload.hash!==null)throw new Error('CONFLICT');
  const ext=file.name.split('.').at(-1)?.toLowerCase()??'',mime=types[ext];
  if(!mime||file.size<1||file.size>IMPORT_BYTES||file.name.length>256||
   (file.type&&file.type!==mime&&!(mime==='text/csv'&&file.type==='application/vnd.ms-excel')&&
    !(mime==='text/markdown'&&(file.type==='text/plain'||file.type==='text/x-markdown'))))throw new Error('INVALID_INPUT');
  if(mime===DOCX||mime===XLSX)await this.check(ctx,'office');
  if(mime==='video/mp4')await this.check(ctx,'video');
  const bytes=new Uint8Array(await file.arrayBuffer());
  await this.check(ctx,'original');
  if(mime==='image/jpeg'||mime==='image/png')inspectImage(bytes,mime,file.name);
  else if(textMimes.includes(mime))await importText(bytes,mime as TextMime);
  else if(mime==='application/pdf'&&new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-')throw new Error('INVALID_INPUT');
  else if(mime==='text/csv'){
   // Strict UTF-8 admission; actual delimiter/schema selection is a separate worker preview.
   const decoder=new TextDecoder('utf-8',{fatal:true});
   for(let i=0;i<bytes.length;i+=65536)decoder.decode(bytes.subarray(i,i+65536),{stream:true});
   decoder.decode();
  }
  if((mime===DOCX||mime===XLSX)&&(bytes[0]!==80||bytes[1]!==75||bytes[2]!==3||bytes[3]!==4))throw new Error('INVALID_INPUT');
  if(mime==='video/mp4'&&new TextDecoder().decode(bytes.subarray(4,8))!=='ftyp')throw new Error('INVALID_INPUT');
  await this.check(ctx,'original');
  return this.blobs.attachDocument(this.repo,ctx,id,revision,mime,bytes);
 }
 async officePreview(ctx:OperationContext,id:string,revision:number,format:'docx'|'xlsx'){
  await this.check(ctx,'office');
  const {ref,value}=await readOfficeAttachment(this.repo,this.blobs,ctx,()=>this.snapshot(ctx),()=>this.available('office'),id,revision,format);
  if(value.kind==='docx')this.optionalPreviews.set(value,{value:structuredClone(value),text:value.text,hash:ref.hash,id,revision,epoch:ctx.policyEpoch,feature:'office'});
  return value;
 }
 async mediaPreview(ctx:OperationContext,id:string,revision:number,mime:'image/png'|'image/jpeg'|'video/mp4'){
  const feature=mime==='video/mp4'?'video':'ocr';await this.check(ctx,feature);
  const {ref,result}=await readOptionalMedia(this.repo,this.blobs,ctx,()=>this.available(feature),id,revision,mime,this.release?.ocrAssets);
  if(result.kind==='ocr')this.optionalPreviews.set(result,{value:structuredClone(result),text:result.text,hash:ref.hash,id,revision,epoch:ctx.policyEpoch,feature:'ocr'});
  return result;
 }
 async confirmOptional(ctx:OperationContext,id:string,revision:number,preview:object){
  const entry=this.optionalPreviews.get(preview);
  if(!entry||entry.id!==id||entry.revision!==revision||entry.epoch!==ctx.policyEpoch||JSON.stringify(entry.value)!==JSON.stringify(preview))throw new Error('POLICY_DENIED');
  await this.check(ctx,entry.feature);this.optionalPreviews.delete(preview);
  return commitParsedDocument(this.repo,ctx,{recordId:id,revision,parserVersion:1,originalHash:entry.hash,originalPages:1,partial:false,pages:[{page:1,text:entry.text}]},false);
 }
 async textPreview(ctx:OperationContext,id:string,revision:number,mime:TextMime){
  await this.check(ctx,'original');
  const ref=await attachmentSource(this.repo,ctx,id,revision,mime);
  const value=await importText(await this.blobs.read(ctx,ref.attachment),mime);
  if(value.hash!==ref.hash)throw new Error('STALE_OPERATION');
  await this.check(ctx,'original');
  const view=structuredClone(value);this.textPreviews.set(view,{value,id,revision,epoch:ctx.policyEpoch});return view;
 }
 async textConfirm(ctx:OperationContext,id:string,revision:number,preview:object,confirmed:boolean){
  const entry=this.textPreviews.get(preview);
  await this.check(ctx,'original');
  if(!confirmed||!entry||entry.id!==id||entry.revision!==revision||entry.epoch!==ctx.policyEpoch||
   JSON.stringify(entry.value)!==JSON.stringify(preview))throw new Error('POLICY_DENIED');
  this.textPreviews.delete(preview);
  return commitParsedDocument(this.repo,ctx,{recordId:id,revision,parserVersion:1,originalHash:entry.value.hash,
   originalPages:1,partial:false,pages:[{page:1,text:entry.value.text}]},false);
 }
 async pdfPreview(ctx:OperationContext,id:string,revision:number,start:number,end:number){
  return previewPdf(this.repo,this.blobs,ctx,()=>this.snapshot(ctx),id,revision,{start,end},()=>this.available('pdf'));
 }
 async pdfConfirm(ctx:OperationContext,id:string,revision:number,preview:PdfPreview,confirmed:boolean,partial:boolean){
  await this.check(ctx,'pdf');return acceptPdf(this.repo,ctx,id,revision,preview,confirmed,partial);
 }
 async csvHeader(ctx:OperationContext,id:string,revision:number,delimiter:DatasetOptions['delimiter']){
  await this.check(ctx,'analytics');const ref=await attachmentSource(this.repo,ctx,id,revision,'text/csv');
  const buffer=await runLocalProcessing(ctx,()=>this.snapshot(ctx),async()=>{
   if(!this.available('analytics'))return false;
   return JSON.stringify(ref)===JSON.stringify(await attachmentSource(this.repo,ctx,id,revision,'text/csv'));
  },()=>new Worker(new URL('../../workers/csv.worker.ts',import.meta.url),{type:'module'}),
   async()=>packLocal({mode:'inspect',delimiter},await this.blobs.read(ctx,ref.attachment)),30000);
  return headerSchema.parse(decodeResult(buffer));
 }
 async workbookPreview(ctx:OperationContext,id:string,revision:number,options:import('./analytics-client').WorkbookOptions){
  await this.check(ctx,'office');await this.check(ctx,'analytics');return this.analytics.previewWorkbook(ctx,id,revision,options);
 }
 csvPreview(ctx:OperationContext,id:string,revision:number,options:DatasetOptions){return this.analytics.preview(ctx,id,revision,options);}
 csvConfirm(ctx:OperationContext,m:DatasetManifest,confirmed:boolean,partial:boolean){return this.analytics.confirm(ctx,m,confirmed,partial);}
 csvLoad(ctx:OperationContext,id:string,revision:number){return this.analytics.load(ctx,id,revision);}
 async datasetPage(ctx:OperationContext,id:string,revision:number,offset:number,limit:number):Promise<DatasetPage|null>{
  validateSheetPageBounds(offset,limit);
  await this.check(ctx,'analytics');
  return this.analytics.readPage(ctx,id,revision,offset,limit);
 }
 async workbookSheetPage(ctx:OperationContext,id:string,revision:number,sheetName:string|undefined,offset:number,limit:number):Promise<WorkbookSheetPage>{
  validateSheetPageBounds(offset,limit);
  await this.check(ctx,'office');
  await this.check(ctx,'analytics');
  const {ref,value}=await readOfficeAttachment(this.repo,this.blobs,ctx,()=>this.snapshot(ctx),()=>this.available('office')&&this.available('analytics'),id,revision,'xlsx');
  if(value.kind!=='xlsx')throw new Error('INVALID_INPUT');
  await this.check(ctx,'office');
  await this.check(ctx,'analytics');
  this.snapshot(ctx);
  return sliceWorkbookSheetPage(value,ref.source,sheetName,offset,limit);
 }
 csvQuery(ctx:OperationContext,m:DatasetManifest,query:unknown){return this.analytics.query(ctx,m,query);}
 close(){this.analytics.clear();}
}
