import {z} from 'zod';
import type {OperationContext} from '../contracts/runtime';
import {remainingMs,CHAT_RESPONSE_BYTES} from '../contracts/runtime';
import type {SafeError} from '../contracts/errors';
import {failure,errorCode} from '../contracts/errors';
import type {Source} from '../contracts/domain';
import {MAX_RESPONSE_BLOCKS} from '../contracts/response-blocks';
import type {BoundResponseBlock,ResponseBlockProposal} from '../contracts/response-blocks';
import {readPayload} from '../policy/payload';
import type {AdmissionRequest} from '../policy/egress';
import type {EgressBroker,PersistResult} from '../policy/dispatch';
import type {ModelResult} from './adapters/hybrid';
import {parseResponsePresentation} from './response-presentation';
import type {HostCapturedToolResult,HostRecordEvidence} from './response-evidence';
import {
 bindProposalsWithInlineCharts,
 sanitizeSafeDescriptorText,
 synthesizeChatToolProposals,
} from './chat-tools-synthesizer';
import type {SynthesizableWorkspaceItem,VisualToolSelection} from './chat-tools-synthesizer';

const finalSchema=z.object({text:z.string().max(CHAT_RESPONSE_BYTES).refine(text=>new TextEncoder().encode(text).length<=CHAT_RESPONSE_BYTES),observed:z.enum(['ON_DEVICE','IN_CLOUD','UNKNOWN']),
 finish:z.string().max(64),blocked:z.boolean(),elapsedMs:z.number().int().nonnegative()}).strict();
export type ChatEvent=Readonly<({kind:'start'}|{kind:'chunk';text:string}|{kind:'final';text:string;observed:ModelResult['observed'];blocks?:readonly BoundResponseBlock[]}|
 {kind:'error';error:SafeError;partial:boolean}|{kind:'cancel';partial:boolean})&{runId:string;epoch:number;sequence:number}>;
type EventBody=ChatEvent extends infer E?E extends ChatEvent?Omit<E,'runId'|'epoch'|'sequence'>:never:never;
export interface ChatAuthority{
 current():Promise<boolean>;
 emit(event:ChatEvent):void;
 /** Canonical local persistence with lineage/revision checks; no unguarded cloud writes. */
 saveLocal(text:string,evidence:readonly Source[],blocks?:readonly BoundResponseBlock[]):Promise<void>;
}
export interface OrdinaryBlockBindOptions{
 readonly question?:string;
 readonly items?:readonly SynthesizableWorkspaceItem[];
 readonly allowedSources?:readonly Source[];
 readonly records?:ReadonlyMap<string,HostRecordEvidence>|Readonly<Record<string,HostRecordEvidence>>;
 readonly citations?:ReadonlyMap<string,Source>|Readonly<Record<string,Source>>;
 readonly toolResults?:ReadonlyMap<string,HostCapturedToolResult>|Readonly<Record<string,HostCapturedToolResult>>;
 readonly forceTools?:VisualToolSelection;
}

/** Parse and bind inert illustrative or grounded response blocks for ordinary chat inference. */
export function bindOrdinaryResponseBlocks(
 context:OperationContext,
 text:string,
 observed:ModelResult['observed'],
 options?:OrdinaryBlockBindOptions,
):readonly BoundResponseBlock[]|undefined{
 const presentation=parseResponsePresentation({text,role:'assistant',status:'complete',streaming:false,grounded:false,channel:'chat'});
 const synthesized=synthesizeChatToolProposals({
  question:options?.question??'',
  responseText:text,
  ...(options?.items?{items:options.items}:{}),
  ...(options?.records?{records:options.records}:{}),
  ...(options?.allowedSources?{allowedSources:options.allowedSources}:{}),
  ...(options?.citations?{existingCitations:options.citations}:{}),
  ...(options?.forceTools?{forceTools:options.forceTools}:{}),
  existingProposals:presentation.proposals,
 });
 const mergedCitations=new Map<string,Source>(synthesized.citations);
 const mergedToolResults=new Map<string,HostCapturedToolResult>();
 if(options?.toolResults){
  if(options.toolResults instanceof Map){
   for(const [k,v] of options.toolResults)mergedToolResults.set(k,v);
  }else{
   for(const [k,v] of Object.entries(options.toolResults))mergedToolResults.set(k,v);
  }
 }
 for(const [k,v] of synthesized.toolResults)mergedToolResults.set(k,v);

 const combinedProposals:ResponseBlockProposal[]=[
  ...presentation.proposals,
  ...synthesized.proposals,
 ];
 if(options?.allowedSources?.length&&options.records&&presentation.proposals.length===0){
  let previewCount=0;
  options.allowedSources.forEach((src,index)=>{
   if(previewCount>=4||combinedProposals.length>=MAX_RESPONSE_BLOCKS)return;
   const rec=options.records instanceof Map?options.records.get(src.id):(options.records as Readonly<Record<string,HostRecordEvidence>>)[src.id];
   if(!rec||rec.metadata.kind==='secret'||!rec.normalizedText?.trim())return;
   const handle=`cite-${index+1}`;
   if(!mergedCitations.has(handle))mergedCitations.set(handle,src);
   const safeTitle=sanitizeSafeDescriptorText(rec.title,256,'Workspace Source');
   combinedProposals.push({version:1,kind:'reference-preview',citationHandle:handle,title:safeTitle});
   previewCount++;
  });
 }
 if(combinedProposals.length===0)return undefined;
 const bound=bindProposalsWithInlineCharts({
  proposals:combinedProposals.slice(0,MAX_RESPONSE_BLOCKS),
  context,
  observed,
  allowedSources:options?.allowedSources??[],
  ...(options?.records?{records:options.records}:{}),
  ...(mergedCitations.size>0?{citations:mergedCitations}:{}),
  ...(mergedToolResults.size>0?{toolResults:mergedToolResults}:{}),
 });
 return bound.blocks.length>0?bound.blocks:undefined;
}
export class ChatRun{
 #sequence=0;#bytes=0;#closed=false;#started=false;#controller=new AbortController();
 readonly signal:AbortSignal;
 constructor(private readonly ctx:OperationContext,private readonly authority:ChatAuthority){
  this.signal=AbortSignal.any([ctx.signal,this.#controller.signal]);
  this.signal.addEventListener('abort',()=>{this.#closed=true;},{once:true});
 }
 private alive(){return !this.#closed&&!this.signal.aborted&&remainingMs(this.ctx)>0;}
 private async current(){return this.alive()&&await this.authority.current()&&this.alive();}
 private event(body:EventBody){
  if(this.#closed||this.signal.aborted)return;
  this.authority.emit(Object.freeze({...body,runId:this.ctx.operationId,epoch:this.ctx.policyEpoch,sequence:this.#sequence++}) as ChatEvent);
 }
 private async chunk(text:string){
  if(!await this.current())return;
  const n=new TextEncoder().encode(text).length;
  if(this.#bytes+n>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');this.#bytes+=n;this.event({kind:'chunk',text});
 }
 private valid(result:ModelResult){return result.finish==='STOP'&&!result.blocked&&!!result.text.trim()&&new TextEncoder().encode(result.text).length<=CHAT_RESPONSE_BYTES;}
 private claim(){if(this.#started||!this.alive())throw new Error('STALE_OPERATION');this.#started=true;}
 private async start(){if(!await this.current())throw new Error('STALE_OPERATION');this.event({kind:'start'});}
 private safeError(error:unknown):SafeError{
  const parsed=errorCode.safeParse(error instanceof Error?error.message:null);
  return failure(parsed.success?parsed.data:'MODEL_UNAVAILABLE');
 }
 async local(run:(signal:AbortSignal,chunk:(text:string)=>Promise<void>)=>Promise<ModelResult>,evidence:readonly Source[]){
  this.claim();
  try{
   await this.start();
   if(!this.alive())return;
   const result=await run(this.signal,text=>this.chunk(text));
   if(!await this.current())return;
   if(!this.valid(result)||result.observed!=='ON_DEVICE')throw new Error('INVALID_INPUT');
   const blocks=bindOrdinaryResponseBlocks(this.ctx,result.text,result.observed);
   if(blocks)await this.authority.saveLocal(result.text,evidence,blocks);
   else await this.authority.saveLocal(result.text,evidence);
   if(await this.current())this.event({kind:'final',text:result.text,observed:result.observed,...(blocks?{blocks}:{})});
  }catch(error){if(await this.current())this.event({kind:'error',error:this.safeError(error),partial:this.#bytes>0});}
  finally{this.#closed=true;}
 }
 async cloud(broker:EgressBroker,request:AdmissionRequest,adapterId:string,persist:PersistResult){
  this.claim();
  try{
   if(request.context!==this.ctx)throw new Error('POLICY_DENIED');
   const payload=readPayload(request.candidate),mode=payload.config.mode,purpose=payload.purpose;
   await this.start();if(!this.alive())return;let final:ModelResult|undefined;
   const cancel=()=>broker.cancelGrant(request.token);
   this.signal.addEventListener('abort',cancel,{once:true});
   try{
    const outcome=await broker.stream(request,adapterId,event=>{
     // Broker applies events under the admission lock. No awaits or second dispatch in callback.
     if(event.kind==='chunk'&&typeof event.data==='string'){
      const n=new TextEncoder().encode(event.data).length;
      if(this.#bytes+n>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');this.#bytes+=n;
      this.event({kind:'chunk',text:event.data});
     }
    },async(data,guard)=>{
     const parsed=finalSchema.safeParse(data);
     if(!parsed.success||!this.valid(parsed.data)||(parsed.data.observed!=='IN_CLOUD'&&(mode==='ONLY_IN_CLOUD'||parsed.data.observed!=='ON_DEVICE'))||!await this.current())throw new Error('POLICY_DENIED');
     await persist(parsed.data,guard);final=parsed.data;
    });
    if(await this.current()){
     if(outcome.status==='applied'&&final){
      const blocks=purpose==='inference'?bindOrdinaryResponseBlocks(this.ctx,final.text,final.observed,{question:payload.query}):undefined;
      if(await this.current())this.event({kind:'final',text:final.text,observed:final.observed,...(blocks?{blocks}:{})});
     }
     else this.event({kind:'error',error:failure(outcome.status==='denied'?'POLICY_DENIED':'MODEL_UNAVAILABLE'),partial:this.#bytes>0});
    }
   }finally{this.signal.removeEventListener('abort',cancel);}
  }catch(error){if(await this.current())this.event({kind:'error',error:this.safeError(error),partial:this.#bytes>0});}
  finally{this.#closed=true;}
 }
 stop(){
  if(!this.#closed)this.event({kind:'cancel',partial:this.#bytes>0});
  this.#controller.abort();this.#closed=true;
 }
}
