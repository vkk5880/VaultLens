import type {z} from 'zod';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from '../knowledge/repository';
import {LocalEvidence} from '../knowledge/evidence';
import {retrieveLocal} from '../knowledge/retrieval';
import {normalizedSourceText} from '../knowledge/provenance';
import type {NormalRecord} from '../storage/schema';
import type {toolArguments} from '../ai/schemas';
import {fieldValue,queryRecords} from './query-builder';

export class KnowledgeTools{
 readonly evidence:LocalEvidence;
 constructor(private readonly repo:KnowledgeRepository,private readonly ctx:OperationContext){this.evidence=new LocalEvidence(repo,ctx);}
 private async item(record:NormalRecord){
  const text=normalizedSourceText(record,{});
  if(!text)return null;
  let end=Math.min(text.length,2048);
  const last=text.charCodeAt(end-1);if(last>=0xd800&&last<=0xdbff)end--;
  if(end===0)return null;
  const evidence=await this.evidence.mint(record.metadata.id,record.metadata.revision,0,end);
  return {handle:evidence.handle,revision:record.metadata.revision,title:record.payload.title,
   snippet:evidence.snippet,complete:end===text.length};
 }
 async search(args:z.infer<typeof toolArguments.search_memory>){
  const result=await retrieveLocal(this.repo,this.ctx,{text:args.query,kinds:args.kind?[args.kind]:[],tags:args.tag?[args.tag]:[],limit:args.limit});
  const rows=[];
  for(const hit of result.results){
   const record=await this.repo.read(this.ctx,hit.id);
   if(!record||record.metadata.revision!==hit.revision||record.metadata.policy.version!==hit.policyVersion)throw new Error('STALE_OPERATION');
   const item=await this.item(record);if(item)rows.push(item);
  }
  return {rows,complete:result.status!=='partial'&&!result.nextCursor&&!result.snippetsTruncated&&rows.every(row=>row.complete)};
 }
 async record(handle:string){
  const evidence=await this.evidence.resolve(handle);if(!evidence)throw new Error('POLICY_DENIED');
  const record=await this.repo.read(this.ctx,evidence.source.id);
  if(!record||record.metadata.revision!==evidence.source.revision||record.metadata.policy.version!==evidence.source.policyVersion)throw new Error('POLICY_DENIED');
  return record;
 }
 async get(args:z.infer<typeof toolArguments.get_record>){
  const record=await this.record(args.handle);
  return {handle:args.handle,revision:record.metadata.revision,fields:Object.fromEntries(args.fields.map(field=>[field,fieldValue(record,field)]))};
 }
 async related(args:z.infer<typeof toolArguments.list_related>){
  const record=await this.record(args.handle),snapshot=await this.repo.scanLocal(this.ctx);
  const ids=new Set(record.metadata.lineage.map(ref=>ref.id));
  const selected=snapshot.records.filter(r=>ids.has(r.metadata.id)||(args.relation==='related'&&r.metadata.lineage.some(ref=>ref.id===record.metadata.id)));
  const rows=[];for(const candidate of selected.slice(0,20)){const item=await this.item(candidate);if(item)rows.push(item);}
  return {rows,complete:!snapshot.partial&&selected.length<=20&&rows.every(row=>row.complete)};
 }
 async query(args:z.infer<typeof toolArguments.query_records>){
  const snapshot=await this.repo.scanLocal(this.ctx);
  const selected=queryRecords(snapshot.records,args);
  const rows=[];for(const record of selected.slice(0,args.limit)){const item=await this.item(record);if(item)rows.push(item);}
  return {rows,complete:!snapshot.partial&&selected.length<=args.limit&&rows.every(row=>row.complete)};
 }
 clear(){this.evidence.clear();}
}
