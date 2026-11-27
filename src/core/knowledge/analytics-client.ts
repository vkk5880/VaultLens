import {z} from 'zod';
import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import type {NormalBlobStore} from '../storage/blob-store';
import {attachmentSource} from './attachment-source';
import {manifestSchema} from './dataset';
import type {DatasetColumn,DatasetManifest} from './dataset';
import {compileAnalytics} from '../tools/analytics-query';
import {resultSchema} from '../tools/analytics-result';
import {packLocal,decodeResult,runLocalProcessing} from './local-processing';

type Options={columns:readonly Omit<DatasetColumn,'id'|'label'>[];timezone:string;delimiter:','|';'|'\t';confirmPartial:boolean};
const previewSchema=z.object({manifest:manifestSchema,rows:z.array(z.unknown()).max(100000)}).strict();
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
/** A preview is operation-local; no parallel persistent dataset store. */
export class AnalyticsClient{
 #previews=new WeakMap<DatasetManifest,DatasetManifest>();
 constructor(private readonly repo:KnowledgeRepository,private readonly blobs:NormalBlobStore,
  private readonly current:()=>OperationSnapshot,private readonly verified:()=>boolean){}
 private async original(ctx:OperationContext,id:string,revision:number){
  if(!this.verified())throw new Error('MODEL_UNAVAILABLE');
  return attachmentSource(this.repo,ctx,id,revision,'text/csv');
 }
 async preview(ctx:OperationContext,id:string,revision:number,options:Options):Promise<DatasetManifest>{
  const original=await this.original(ctx,id,revision);
  const input={...structuredClone(options),source:original.source,hash:original.hash};
  const authorized=async()=>same(original,await this.original(ctx,id,revision));
  const buffer=await runLocalProcessing(ctx,this.current,authorized,
   ()=>new Worker(new URL('../../workers/csv.worker.ts',import.meta.url),{type:'module'}),
   async()=>packLocal(input,await this.blobs.read(ctx,original.attachment)),30000);
  const parsed=previewSchema.parse(decodeResult(buffer)),m=parsed.manifest;
  if(!same(m.source,original.source)||m.hash!==original.hash||m.rowCount!==parsed.rows.length||
   m.partial&&!input.confirmPartial)throw new Error('INVALID_INPUT');
  this.#previews.set(m,structuredClone(m));return m;
 }
 async query(ctx:OperationContext,preview:DatasetManifest,request:unknown){
  const approved=this.#previews.get(preview);
  if(!approved||!same(approved,preview))throw new Error('POLICY_DENIED');
  const manifest=structuredClone(approved),query=compileAnalytics(request,manifest).query;
  const {id,revision}=manifest.source,original=await this.original(ctx,id,revision);
  if(!same(original.source,manifest.source)||original.hash!==manifest.hash)throw new Error('STALE_OPERATION');
  const buffer=await runLocalProcessing(ctx,this.current,async()=>same(original,await this.original(ctx,id,revision)),
   ()=>new Worker(new URL('../../workers/analytics.worker.ts',import.meta.url),{type:'module'}),
   async()=>packLocal({manifest,query},await this.blobs.read(ctx,original.attachment)),10000);
  const result=resultSchema.parse(decodeResult(buffer));
  if(!same(result.manifest,manifest)||!same(result.query,query))throw new Error('INVALID_INPUT');
  return result;
 }
 clear(){this.#previews=new WeakMap();}
}
