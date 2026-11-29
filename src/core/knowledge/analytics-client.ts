import {isCurrent} from '../contracts/runtime';
import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {Source} from '../contracts/domain';
import {MAX_SHEET_PAGE_ROWS} from '../contracts/response-blocks';
import type {ResponseColumn} from '../contracts/response-blocks';
import type {KnowledgeRepository} from './repository';
import type {NormalBlobStore} from '../storage/blob-store';
import type {DatasetStore} from '../storage/dataset-store';
import {attachmentSource} from './attachment-source';
import type {DatasetColumn,DatasetManifest,DatasetPreview,TypedRow} from './dataset';
import {validateDataset} from './dataset-batches';
import {compileAnalytics} from '../tools/analytics-query';
import {resultSchema} from '../tools/analytics-result';
import type {AnalyticsResult} from '../tools/analytics-result';
import {digestBytes} from '../storage/transactions';
import {packLocal,decodeResult,runLocalProcessing} from './local-processing';
import type {SheetCell} from './office-sheet';
import type {OfficePreview} from './optional-attachment';

export type DatasetOptions={columns:readonly Omit<DatasetColumn,'id'|'label'>[];timezone:string;delimiter:','|';'|'\t';confirmPartial:boolean};
export type WorkbookOptions=Omit<DatasetOptions,'delimiter'|'timezone'>&{sheet:string;dateSystem:'1900'|'1904';dateSystemConfirmed:true;acceptFormulaCache:boolean};
export interface DatasetPage{
 readonly manifest:DatasetManifest;
 readonly totalRows:number;
 readonly offset:number;
 readonly limit:number;
 readonly rows:readonly TypedRow[];
}
export interface WorkbookSheetPageRow{
 readonly rowNumber:number;
 readonly cells:readonly (string|null)[];
 readonly cellKinds:readonly SheetCell['kind'][];
 readonly formulaCached:readonly boolean[];
}
export interface WorkbookSheetPage{
 readonly source:Source;
 readonly sheetNames:readonly string[];
 readonly sheetName:string;
 readonly dateSystem:'1900'|'1904';
 readonly cachedFormulas:boolean;
 readonly cachedFormulasNotice:string|null;
 readonly columns:readonly ResponseColumn[];
 readonly totalRows:number;
 readonly offset:number;
 readonly limit:number;
 readonly rows:readonly WorkbookSheetPageRow[];
}
export function validateSheetPageBounds(offset:number,limit:number):void{
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(limit)||limit<1||limit>MAX_SHEET_PAGE_ROWS){
  throw new Error('INVALID_INPUT');
 }
}
function columnCoordinate(index:number):string{
 let value=index,label='';
 while(value>0){
  const rem=(value-1)%26;
  label=String.fromCharCode(65+rem)+label;
  value=Math.floor((value-1)/26);
 }
 return label;
}
export function sliceWorkbookSheetPage(
 preview:Extract<OfficePreview,{kind:'xlsx'}>,
 source:Source,
 sheetName:string|undefined,
 offset:number,
 limit:number,
):WorkbookSheetPage{
 validateSheetPageBounds(offset,limit);
 const sheetNames=Object.freeze(preview.sheets.map(s=>s.name));
 const sheet=sheetName===undefined?preview.sheets[0]:preview.sheets.find(s=>s.name===sheetName);
 if(!sheet)throw new Error('INVALID_INPUT');
 const byRow=new Map<number,Map<number,SheetCell>>();
 let width=0,cachedFormulas=false;
 for(const cell of sheet.cells){
  if(cell.kind==='formula-cache'||cell.kind==='formula-missing')cachedFormulas=true;
  let rowMap=byRow.get(cell.row);
  if(!rowMap){rowMap=new Map();byRow.set(cell.row,rowMap);}
  rowMap.set(cell.column,cell);
  width=Math.max(width,cell.column);
 }
 if(width>256)throw new Error('QUOTA');
 const rowNumbers=[...byRow.keys()].sort((a,b)=>a-b);
 const columns:ResponseColumn[]=Array.from({length:width},(_,i)=>Object.freeze({
  id:`c${i+1}`,
  label:columnCoordinate(i+1),
  type:'string' as const,
  scale:0,
  unit:null,
  currency:null,
 }));
 const rows:WorkbookSheetPageRow[]=rowNumbers.slice(offset,offset+limit).map(rowNumber=>{
  const rowMap=byRow.get(rowNumber);
  const cells:(string|null)[]=[];
  const cellKinds:SheetCell['kind'][]=[];
  const formulaCached:boolean[]=[];
  for(let col=1;col<=width;col++){
   const cell=rowMap?.get(col);
   cells.push(cell?.kind==='formula-missing'?null:(cell?.value??null));
   cellKinds.push(cell?.kind??'string');
   formulaCached.push(cell?.kind==='formula-cache');
  }
  return Object.freeze({
   rowNumber,
   cells:Object.freeze(cells),
   cellKinds:Object.freeze(cellKinds),
   formulaCached:Object.freeze(formulaCached),
  });
 });
 return Object.freeze({
  source:Object.freeze({...source}),
  sheetNames,
  sheetName:sheet.name,
  dateSystem:preview.dateSystem,
  cachedFormulas,
  cachedFormulasNotice:cachedFormulas?'Cached formula values are shown as stored; workbook formulas are not executed.':null,
  columns:Object.freeze(columns),
  totalRows:rowNumbers.length,
  offset,
  limit,
  rows:Object.freeze(rows),
 });
}
const XLSX='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_EXPORT_RECEIPTS=16;
const EXPORT_RECEIPT_TTL_MS=300_000;
const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?
 Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,val])=>[k,canonical(val)])):v;
const same=(a:unknown,b:unknown)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
const digestCanonical=(v:unknown)=>digestBytes(new TextEncoder().encode(JSON.stringify(canonical(v))));
function deepFreeze<T>(value:T):T{
 if(value&&typeof value==='object'&&!Object.isFrozen(value)){
  Object.freeze(value);
  for(const item of Array.isArray(value)?value:Object.values(value))deepFreeze(item);
 }
 return value;
}
export interface AnalyticsExportReceipt{
 readonly receiptId:string;
 readonly profileId:string;
 readonly source:Source;
 readonly datasetHash:string;
 readonly policyEpoch:number;
 readonly policyVersion:number;
 readonly lineageDigest:string;
 readonly policyDigest:string;
 readonly queryDigest:string;
 readonly resultDigest:string;
 readonly result:AnalyticsResult;
 readonly createdAt:number;
}
export class AnalyticsClient{
 #previews=new WeakMap<DatasetManifest,{data:DatasetPreview;epoch:number}>();
 #receiptsById=new Map<string,AnalyticsExportReceipt>();
 #receiptOrder:string[]=[];
 #receiptByResult=new WeakMap<AnalyticsResult,AnalyticsExportReceipt>();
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
 async readPage(ctx:OperationContext,id:string,revision:number,offset:number,limit:number):Promise<DatasetPage|null>{
  validateSheetPageBounds(offset,limit);
  const original=await this.original(ctx,id,revision);
  const dataset=await this.store.read(ctx,id,revision);
  if(!dataset)return null;
  if(!same(dataset.manifest.source,original.source)||dataset.manifest.hash!==original.hash)throw new Error('STALE_OPERATION');
  if(!isCurrent(ctx,this.current(ctx))||!this.verified())throw new Error('STALE_OPERATION');
  await this.repo.assertEpoch(ctx);
  const rows=dataset.rows.slice(offset,offset+limit);
  return Object.freeze({
   manifest:structuredClone(dataset.manifest),
   totalRows:dataset.manifest.rowCount,
   offset,
   limit,
   rows:Object.freeze(rows.map(row=>Object.freeze({row:row.row,cells:Object.freeze([...row.cells])}))),
  });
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
  const fresh=await this.original(ctx,id,revision);
  const record=await this.repo.read(ctx,id);
  await this.repo.assertEpoch(ctx);
  if(!record||record.metadata.revision!==revision||record.metadata.policy.version!==preview.source.policyVersion||
   record.payload.hash!==preview.hash||fresh.hash!==preview.hash||!isCurrent(ctx,this.current(ctx))){
   throw new Error('STALE_OPERATION');
  }
  const receipt:AnalyticsExportReceipt=deepFreeze({
   receiptId:crypto.randomUUID(),
   profileId:ctx.profileId,
   source:{...fresh.source},
   datasetHash:fresh.hash,
   policyEpoch:ctx.policyEpoch,
   policyVersion:record.metadata.policy.version,
   lineageDigest:await digestCanonical(record.metadata.lineage),
   policyDigest:await digestCanonical(record.metadata.policy),
   queryDigest:await digestCanonical(result.query),
   resultDigest:await digestCanonical(result),
   result:structuredClone(result),
   createdAt:performance.now(),
  });
  if(this.#receiptOrder.length>=MAX_EXPORT_RECEIPTS){
   const oldest=this.#receiptOrder.shift();
   if(oldest!==undefined)this.#receiptsById.delete(oldest);
  }
  this.#receiptOrder.push(receipt.receiptId);
  this.#receiptsById.set(receipt.receiptId,receipt);
  this.#receiptByResult.set(result,receipt);
  return result;
 }
 async resolveExportReceipt(ctx:OperationContext,candidate:AnalyticsResult):Promise<AnalyticsExportReceipt|null>{
  try{
   if(!this.verified()||!isCurrent(ctx,this.current(ctx)))return null;
   const receipt=this.#receiptByResult.get(candidate);
   if(!receipt||this.#receiptsById.get(receipt.receiptId)!==receipt)return null;
   if(performance.now()-receipt.createdAt>=EXPORT_RECEIPT_TTL_MS){
    this.#receiptsById.delete(receipt.receiptId);
    return null;
   }
   if(receipt.profileId!==ctx.profileId||receipt.policyEpoch!==ctx.policyEpoch)return null;
   if((await digestCanonical(candidate))!==receipt.resultDigest||(await digestCanonical(candidate.query))!==receipt.queryDigest)return null;
   const fresh=await this.original(ctx,receipt.source.id,receipt.source.revision);
   const record=await this.repo.read(ctx,receipt.source.id);
   if(!record||record.metadata.revision!==receipt.source.revision||record.metadata.policy.version!==receipt.policyVersion||
    record.payload.hash!==receipt.datasetHash||fresh.hash!==receipt.datasetHash)return null;
   if((await digestCanonical(record.metadata.lineage))!==receipt.lineageDigest||
    (await digestCanonical(record.metadata.policy))!==receipt.policyDigest)return null;
   const approved=await this.store.read(ctx,receipt.source.id,receipt.source.revision);
   if(!approved||!same(approved.manifest,receipt.result.manifest))return null;
   await this.repo.assertEpoch(ctx);
   if(!isCurrent(ctx,this.current(ctx)))return null;
   return receipt;
  }catch{return null;}
 }
 clearReceipts(){this.#receiptsById.clear();this.#receiptOrder.length=0;this.#receiptByResult=new WeakMap();}
 clear(){this.#previews=new WeakMap();this.clearReceipts();}
}
