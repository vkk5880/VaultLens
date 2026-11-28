import {z} from 'zod';
import type {OperationContext} from '../contracts/runtime';
import {remainingMs,CHAT_RESPONSE_BYTES} from '../contracts/runtime';
import type {SafeError} from '../contracts/errors';
import {failure} from '../contracts/errors';
import type {Source} from '../contracts/domain';
import {readPayload} from '../policy/payload';
import type {AdmissionRequest} from '../policy/egress';
import type {EgressBroker,PersistResult} from '../policy/dispatch';
import type {ModelResult} from './adapters/hybrid';

const finalSchema=z.object({text:z.string().max(CHAT_RESPONSE_BYTES).refine(text=>new TextEncoder().encode(text).length<=CHAT_RESPONSE_BYTES),observed:z.enum(['ON_DEVICE','IN_CLOUD','UNKNOWN']),
 finish:z.string().max(64),blocked:z.boolean(),elapsedMs:z.number().int().nonnegative()}).strict();
export type ChatEvent=Readonly<({kind:'start'}|{kind:'chunk';text:string}|{kind:'final';text:string;observed:ModelResult['observed']}|
 {kind:'error';error:SafeError;partial:boolean}|{kind:'cancel';partial:boolean})&{runId:string;epoch:number;sequence:number}>;
type EventBody=ChatEvent extends infer E?E extends ChatEvent?Omit<E,'runId'|'epoch'|'sequence'>:never:never;
export interface ChatAuthority{
 current():Promise<boolean>;
 emit(event:ChatEvent):void;
 /** Canonical local persistence with lineage/revision checks; no unguarded cloud writes. */
 saveLocal(text:string,evidence:readonly Source[]):Promise<void>;
}
export class ChatRun{
 #sequence=0;#bytes=0;#closed=false;#started=false;#controller=new AbortController();
 readonly signal:AbortSignal;
 constructor(private readonly ctx:OperationContext,private readonly authority:ChatAuthority){
  this.signal=AbortSignal.any([ctx.signal,this.#controller.signal]);
  this.signal.addEventListener('abort',()=>{this.#closed=true;},{once:true});
 }
 private async current(){return !this.#closed&&!this.signal.aborted&&remainingMs(this.ctx)>0&&await this.authority.current();}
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
 private async start(){if(this.#started||!await this.current())throw new Error('STALE_OPERATION');this.#started=true;this.event({kind:'start'});}
 async local(run:(signal:AbortSignal,chunk:(text:string)=>Promise<void>)=>Promise<ModelResult>,evidence:readonly Source[]){
  try{
   await this.start();
   const result=await run(this.signal,text=>this.chunk(text));
   if(!await this.current())return;
   if(!this.valid(result)||result.observed!=='ON_DEVICE')throw new Error('INVALID_INPUT');
   await this.authority.saveLocal(result.text,evidence);
   if(await this.current())this.event({kind:'final',text:result.text,observed:result.observed});
  }catch{if(await this.current())this.event({kind:'error',error:failure('MODEL_UNAVAILABLE'),partial:this.#bytes>0});}
  finally{this.#closed=true;}
 }
 async cloud(broker:EgressBroker,request:AdmissionRequest,adapterId:string,persist:PersistResult){
  try{
   if(request.context!==this.ctx)throw new Error('POLICY_DENIED');
   const mode=readPayload(request.candidate).config.mode;
   await this.start();let final:ModelResult|undefined;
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
     if(outcome.status==='applied'&&final)this.event({kind:'final',text:final.text,observed:final.observed});
     else this.event({kind:'error',error:failure(outcome.status==='denied'?'POLICY_DENIED':'MODEL_UNAVAILABLE'),partial:this.#bytes>0});
    }
   }finally{this.signal.removeEventListener('abort',cancel);}
  }catch{if(await this.current())this.event({kind:'error',error:failure('INTERNAL'),partial:this.#bytes>0});}
  finally{this.#closed=true;}
 }
 stop(){
  if(!this.#closed)this.event({kind:'cancel',partial:this.#bytes>0});
  this.#controller.abort();this.#closed=true;
 }
}
