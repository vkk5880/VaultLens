import {z} from 'zod';
import {toolArguments,toolName} from '../ai/schemas';
import type {ToolName} from '../ai/schemas';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from '../knowledge/repository';
import {KnowledgeTools} from './knowledge-tools';
import {calculate} from './query-builder';
import {abortable} from '../policy/stream';
import {remainingMs} from '../contracts/runtime';
const aliases:Readonly<Record<string,ToolName>>=Object.freeze({save_memory:'propose_save',update_memory:'propose_update',delete_memory:'propose_delete'});
export function normalizeTool(name:string):ToolName|null{
 const parsed=toolName.safeParse(Object.hasOwn(aliases,name)?aliases[name]:name);return parsed.success?parsed.data:null;
}
const row=z.object({handle:z.string().uuid(),revision:z.number().int().positive().safe(),title:z.string().max(256),snippet:z.string().max(2048),complete:z.boolean()}).strict();
const rows=z.object({rows:z.array(row).max(50),complete:z.boolean()}).strict();
const scalar=z.union([z.string().max(2048),z.number().finite(),z.array(z.string().max(64)).max(32),z.null()]);
const aggregate=z.object({handle:z.string().uuid(),revision:z.number().int().positive().safe(),complete:z.boolean(),filteredRows:z.string().regex(/^\d{1,6}$/),rows:z.array(z.object({groups:z.array(z.string().max(1024).nullable()).max(2),value:z.string().max(128).nullable(),denominator:z.string().regex(/^\d{1,6}$/)}).strict()).max(50)}).strict();
const output=z.union([aggregate,rows,z.object({handle:z.string().uuid(),revision:z.number().int().positive().safe(),fields:z.record(scalar)}).strict(),
 z.object({decimal:z.string().max(128),rounded:z.boolean()}).strict(),
 z.object({proposal:z.literal(true),action:z.enum(['propose_save','propose_update','propose_delete'])}).strict()]);
export type ToolResult=Readonly<{status:'ok';value:z.infer<typeof output>}|{status:'denied'|'unavailable'|'invalid'|'cancelled'}>;
export type AnalyticsArgs=z.infer<typeof toolArguments.aggregate_dataset>;
export interface AnalyticsDelegate{
 verified():boolean;
 run(ctx:OperationContext,args:AnalyticsArgs,source:import('../contracts/domain').Source,signal:AbortSignal):Promise<unknown>;
 validate(value:unknown):boolean;
}
export interface ToolAuthority{
 current(ctx:OperationContext):Promise<boolean>;
 /** Must verify model-read scope; the repository must be constructed with the matching authority. */
 modelReadVerified():boolean;
 propose(ctx:OperationContext,name:'propose_save'|'propose_update'|'propose_delete',args:unknown,signal:AbortSignal):Promise<void>;
}
export class ToolRegistry{
 readonly #knowledge:KnowledgeTools;
 #closed=false;
 constructor(private readonly ctx:OperationContext,repo:KnowledgeRepository,private readonly authority:ToolAuthority,
  private readonly analytics?:AnalyticsDelegate){
  this.#knowledge=new KnowledgeTools(repo,ctx);
  ctx.signal.addEventListener('abort',()=>this.clear(),{once:true});
 }
 private live(){return !this.#closed&&!this.ctx.signal.aborted&&remainingMs(this.ctx)>0&&this.authority.modelReadVerified();}
 async current(){try{return this.live()&&await this.authority.current(this.ctx)&&this.live();}catch{return false;}}
 async execute(name:string,input:unknown):Promise<ToolResult>{
  if(!await this.current())return {status:'denied'};
  const tool=normalizeTool(name);if(!tool)return {status:'invalid'};
  const parsed=toolArguments[tool].safeParse(input);if(!parsed.success)return {status:'invalid'};
  const signal=AbortSignal.any([this.ctx.signal,AbortSignal.timeout(Math.max(1,Math.min(15000,remainingMs(this.ctx))))]);
  try{
   const work=async():Promise<unknown>=>{
    switch(tool){
     case 'search_memory':return this.#knowledge.search(toolArguments.search_memory.parse(parsed.data));
     case 'get_record':return this.#knowledge.get(toolArguments.get_record.parse(parsed.data));
     case 'list_related':return this.#knowledge.related(toolArguments.list_related.parse(input));
     case 'query_records':return this.#knowledge.query(toolArguments.query_records.parse(input));
     case 'calculate':return calculate(toolArguments.calculate.parse(input));
     case 'aggregate_dataset':throw new Error('MODEL_UNAVAILABLE');
     case 'propose_save':case 'propose_update':case 'propose_delete':
      if(tool!=='propose_save'){
       const args=toolArguments[tool].parse(parsed.data);const record=await this.#knowledge.record(args.handle);
       if(record.metadata.revision!==args.expectedRevision)throw new Error('STALE_OPERATION');
      }
      if(signal.aborted||!await this.current()||signal.aborted)throw new Error('CANCELLED');
      await this.authority.propose(this.ctx,tool,parsed.data,signal);return {proposal:true,action:tool};
    }
   };
   // Group 05 owns analytics result types; no unverified delegate or unchecked output.
   if(tool==='aggregate_dataset'){
    if(!this.analytics?.verified())return {status:'unavailable'};
    const args=toolArguments.aggregate_dataset.parse(parsed.data);
    const evidence=await this.#knowledge.evidence.resolve(args.handle);
    if(!evidence)return {status:'denied'};
    const record=await this.#knowledge.record(args.handle);
    if(record.metadata.kind!=='dataset'&&(record.metadata.kind!=='document'||
     (record.payload.mime!=='text/csv'&&record.payload.mime!=='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')))return {status:'denied'};
    if(signal.aborted||!await this.current()||signal.aborted||!this.analytics.verified())return {status:'cancelled'};
    const value=await abortable(this.analytics.run(this.ctx,args,evidence.source,signal),signal);
    const result=aggregate.safeParse(value);
    if(!this.analytics.validate(value)||!result.success||result.data.handle!==args.handle||
     result.data.revision!==evidence.source.revision)return {status:'invalid'};
    if(signal.aborted||!await this.current()||!await this.#knowledge.evidence.resolve(args.handle)||!await this.current()||signal.aborted)return {status:'cancelled'};
    if(new TextEncoder().encode(JSON.stringify(result.data)).length>32768)return {status:'invalid'};
    return {status:'ok',value:result.data};
   }
   const value=output.parse(await abortable(work(),signal));
   if(signal.aborted||!await this.current()||signal.aborted)return {status:'cancelled'};
   if(new TextEncoder().encode(JSON.stringify(value)).length>32768)return {status:'invalid'};
   return {status:'ok',value};
  }catch{return {status:signal.aborted?'cancelled':'denied'};}
 }
 async citations(handles:readonly string[]){
  if(handles.length>20||!await this.current())throw new Error('POLICY_DENIED');
  const result=[];
  for(const handle of new Set(handles)){
   const item=await this.#knowledge.evidence.resolve(handle);if(!item)throw new Error('STALE_OPERATION');result.push(item.source);
  }
  if(!await this.current())throw new Error('STALE_OPERATION');return result;
 }
 clear(){this.#closed=true;this.#knowledge.clear();}
}
