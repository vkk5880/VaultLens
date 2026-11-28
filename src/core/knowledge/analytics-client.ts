import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import type {NormalBlobStore} from '../storage/blob-store';
import type {DatasetStore} from '../storage/dataset-store';
import {attachmentSource} from './attachment-source';
import type {DatasetColumn,DatasetManifest,DatasetPreview} from './dataset';
import {validateDataset} from './dataset-batches';
import {compileAnalytics} from '../tools/analytics-query';
import {resultSchema} from '../tools/analytics-result';
import {packLocal,decodeResult,runLocalProcessing} from './local-processing';

export type DatasetOptions={columns:readonly Omit<DatasetColumn,'id'|'label'>[];timezone:string;delimiter:','|';'|'\t';confirmPartial:boolean};
export type WorkbookOptions=Omit<DatasetOptions,'delimiter'|'timezone'>&{sheet:string;dateSystem:'1900'|'1904';dateSystemConfirmed:true;acceptFormulaCache:boolean};
const XLSX='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?
 Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,val])=>[k,canonical(val)])):v;
const same=(a:unknown,b:unknown)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
export class AnalyticsClient{
 #previews=new WeakMap<DatasetManifest,{data:DatasetPreview;epoch:number}>();
 constructor(private readonly repo:KnowledgeRepository,private readonly blobs:NormalBlobStore,
  private readonly current:(ctx:OperationContext)=>OperationSnapshot,private readonly verified:()=>boolean,
  private readonly store:DatasetStore){}
 private async original(ctx:OperationContext,id:string,revision:number){
  if(!this.verified())throw new Error('MODEL_UNAVAILABLE');
  const record=await this.repo.read(ctx,id);
  const mime=record?.payload.mime;if(mime!=='text/csv'&&mime!==XLSX)throw new Error('POLICY_DENIED');
  return attachmentSource(this.repo,ctx,id,revision,mime);
 }
 async preview(ctx:OperationContext,id:string,revision:number,options:DatasetOptions):Promise<DatasetManifest>{
  const original=await this.original(ctx,id,revision);
  const input={...structuredClone(options),source:original.source,hash:original.hash};
  const authorized=async()=>same(original,await this.original(ctx,id,revision));
  const buffer=await runLocalProcessing(ctx,()=>this.current(ctx),authorized,
   ()=>new Worker(new URL('../../workers/csv.worker.ts',import.meta.url),{type:'module'}),
   async()=>packLocal(input,await this.blobs.read(ctx,original.attachment)),30000);
  const data=validateDataset(decodeResult(buffer)),m=data.manifest;
  if(!same(m.source,original.source)||m.hash!==original.hash||m.partial&&!input.confirmPartial)throw new Error('INVALID_INPUT');
  const view=structuredClone(m);
  this.#previews.set(view,{data,epoch:ctx.policyEpoch});return view;
 }
 async previewWorkbook(ctx:OperationContext,id:string,revision:number,options:WorkbookOptions){
  if(!this.verified())throw new Error('MODEL_UNAVAILABLE');
  const original=await attachmentSource(this.repo,ctx,id,revision,XLSX);
  const input={...structuredClone(options),format:'xlsx',timezone:'UTC',source:original.source,hash:original.hash};
  const authorized=async()=>this.verified()&&same(original,await attachmentSource(this.repo,ctx,id,revision,XLSX));
  const buffer=await runLocalProcessing(ctx,()=>this.current(ctx),authorized,()=>new Worker(new URL('../../workers/office.worker.ts',import.meta.url),{type:'module'}),
   async()=>packLocal(input,await this.blobs.read(ctx,original.attachment)),30000);
  const data=validateDataset(decodeResult(buffer)),m=data.manifest;
  if(!same(m.source,original.source)||m.hash!==original.hash||m.partial&&!input.confirmPartial||m.worksheet?.name!==input.sheet||m.worksheet?.dateSystem!==input.dateSystem||m.worksheet?.cachedFormulas!==input.acceptFormulaCache)throw new Error('INVALID_INPUT');
  const view=structuredClone(m);this.#previews.set(view,{data,epoch:ctx.policyEpoch});return view;
 }
 async confirm(ctx:OperationContext,preview:DatasetManifest,confirmed:boolean,partialConfirmed:boolean){
  const entry=this.#previews.get(preview);
  if(!confirmed||!entry||entry.epoch!==ctx.policyEpoch||!same(entry.data.manifest,preview)||
   (preview.partial&&!partialConfirmed))throw new Error('POLICY_DENIED');
  await this.original(ctx,preview.source.id,preview.source.revision);
  const result=await this.store.publish(ctx,entry.data,true);
  this.#previews.delete(preview);return result;
 }
 async load(ctx:OperationContext,id:string,revision:number){
  await this.original(ctx,id,revision);
  return (await this.store.read(ctx,id,revision))?.manifest??null;
 }
 async query(ctx:OperationContext,preview:DatasetManifest,request:unknown){
  const {id,revision}=preview.source;
  const original=await this.original(ctx,id,revision);
  const authorized=async()=>same(original,await this.original(ctx,id,revision));
  const query=compileAnalytics(request,preview).query;
  const buffer=await runLocalProcessing(ctx,()=>this.current(ctx),authorized,
   ()=>new Worker(new URL('../../workers/analytics.worker.ts',import.meta.url),{type:'module'}),async()=>{
    const approved=await this.store.read(ctx,id,revision);
    if(!approved||!same(approved.manifest,preview)||!same(original.source,approved.manifest.source))throw new Error('POLICY_DENIED');
    return packLocal(query,new TextEncoder().encode(JSON.stringify(approved)));
   },10000);
  const result=resultSchema.parse(decodeResult(buffer));
  if(!same(result.manifest,preview)||!same(result.query,query))throw new Error('INVALID_INPUT');
  return result;
 }
 clear(){this.#previews=new WeakMap();}
}
