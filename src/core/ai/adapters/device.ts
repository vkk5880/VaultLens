import {initializeApp,deleteApp} from 'firebase/app';
import {getAI,GoogleAIBackend,getGenerativeModel,InferenceMode,Schema} from 'firebase/ai';
import type {AI,OnDeviceParams} from 'firebase/ai';
import type {PublicFirebaseConfig} from '../../../firebase/config';
import type {OperationContext} from '../../contracts/runtime';
import {remainingMs,CHAT_RESPONSE_BYTES} from '../../contracts/runtime';
import {abortable} from '../../policy/stream';
import {generate,checkSignal,normalizeResponse,responseSource} from './hybrid';
import type {Model} from './hybrid';

export function openDeviceAI(config:PublicFirebaseConfig):{ai:AI;dispose:()=>Promise<void>}{
 const app=initializeApp(config,'vaultlens-device-'+crypto.randomUUID());
 return {ai:getAI(app,{backend:new GoogleAIBackend()}),dispose:()=>deleteApp(app)};
}

export type DevicePrompt=string|{text:string;image:{mimeType:'image/png'|'image/jpeg';data:string}};
export type DeviceState='unavailable'|'downloadable'|'downloading'|'ready'|'error';
export interface DeviceAuthority{
 current(ctx:OperationContext):Promise<boolean>;
 verified():boolean;
 prepareAllowed():boolean;
}
export class DeviceAdapter{
 #model:Model;#state:DeviceState='unavailable';#generation=0;
 constructor(ai:AI,private readonly authority:DeviceAuthority,onDeviceParams?:OnDeviceParams){
  this.#model=getGenerativeModel(ai,{mode:InferenceMode.ONLY_ON_DEVICE,...(onDeviceParams?{onDeviceParams}:{})});
 }
 get state(){return this.#state;}
 async prepare(signal:AbortSignal,progress:(value:number)=>void){
  if(signal.aborted||!navigator.userActivation?.isActive||!this.authority.prepareAllowed())throw new Error('POLICY_DENIED');
  if(this.#state==='downloading')throw new Error('CONFLICT');
  const generation=++this.#generation;this.#state='downloading';
  try{
   await abortable(this.#model.initializeDeviceModel(value=>{
    if(generation===this.#generation&&!signal.aborted&&Number.isFinite(value))progress(value);
   }),signal);
   checkSignal(signal);
   if(generation!==this.#generation||!this.authority.prepareAllowed())throw new Error('POLICY_DENIED');
   this.#state='ready';
  }catch{if(generation===this.#generation)this.#state='error';throw new Error(signal.aborted?'CANCELLED':'MODEL_UNAVAILABLE');}
 }
 async run(ctx:OperationContext,prompt:DevicePrompt,signal:AbortSignal=ctx.signal,stepTimeout=60000){
  const generation=this.#generation;
  const combined=AbortSignal.any([ctx.signal,signal]);
  if(!this.authority.verified()||this.#state!=='ready'||!await this.authority.current(ctx))throw new Error('MODEL_UNAVAILABLE');
  checkSignal(combined);
  if(generation!==this.#generation||this.#state!=='ready'||!this.authority.verified())throw new Error('STALE_OPERATION');
  const text=typeof prompt==='string'?prompt:prompt.text;
  if(typeof text!=='string'||!text.trim()||new TextEncoder().encode(text).length>32768)throw new Error('INVALID_INPUT');
  let input:Parameters<Model['generateContent']>[0]=text;
  if(typeof prompt!=='string'){
   const {mimeType,data}=prompt.image;
   if(!['image/jpeg','image/png'].includes(mimeType)||data.length>180000||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data))throw new Error('INVALID_INPUT');
   const bytes=atob(data);
   if(btoa(bytes)!==data||(mimeType==='image/png'?!bytes.startsWith('\x89PNG\r\n\x1a\n'):!bytes.startsWith('\xff\xd8\xff')))throw new Error('INVALID_INPUT');
   input=[{type:'text' as const,text},{type:'inlineData' as const,inlineData:{mimeType,data}}];
  }
  const timeout=Math.min(60000,stepTimeout,remainingMs(ctx));if(!Number.isFinite(timeout)||timeout<1)throw new Error('TIMEOUT');
  const result=await abortable(generate(this.#model,'ONLY_ON_DEVICE',input,combined,timeout),combined);
  if(!await this.authority.current(ctx)||generation!==this.#generation||!this.authority.verified()||combined.aborted)throw new Error('STALE_OPERATION');
  return result;
 }
 async stream(ctx:OperationContext,text:string,signal:AbortSignal,stepTimeout:number,chunk:(text:string)=>void|Promise<void>){
  const generation=this.#generation;
  if(!this.authority.verified()||this.#state!=='ready'||!await this.authority.current(ctx)||
   typeof text!=='string'||!text.trim()||new TextEncoder().encode(text).length>32768)throw new Error('MODEL_UNAVAILABLE');
  const timeout=Math.min(60000,stepTimeout,remainingMs(ctx));
  if(!Number.isFinite(timeout)||timeout<1)throw new Error('TIMEOUT');
  const timer=AbortSignal.timeout(Math.floor(timeout));
  const combined=AbortSignal.any([ctx.signal,signal,timer]);
  const check=async()=>{
   checkSignal(combined);
   if(!await this.authority.current(ctx)||generation!==this.#generation||this.#state!=='ready'||!this.authority.verified())throw new Error('STALE_OPERATION');
   checkSignal(combined);
  };
  const started=performance.now();await check();
  let iterator:ReturnType<Awaited<ReturnType<Model['generateContentStream']>>['stream'][typeof Symbol.asyncIterator]>|undefined;
  let bytes=0,visible=true;
  try{
   const stream=await abortable(this.#model.generateContentStream(text,{signal:combined,timeout}),combined);
   iterator=stream.stream[Symbol.asyncIterator]();
   void stream.response.catch(()=>{});
   for(;;){
    const next=await abortable(iterator.next(),combined);if(next.done)break;await check();
    const source=responseSource(next.value,'ONLY_ON_DEVICE');
    const value=next.value.text();bytes+=new TextEncoder().encode(value).length;
    if(bytes>CHAT_RESPONSE_BYTES)throw new Error('QUOTA');
    // Once a chunk is unverifiable, suppress the rest of the preview to avoid a misleading gap.
    if(source==='UNKNOWN')visible=false;
    if(value&&visible)await abortable(Promise.resolve(chunk(value)),combined);
   }
   const response=await abortable(stream.response,combined);await check();
   return normalizeResponse(response,'ONLY_ON_DEVICE',started);
  }catch(error){
   if(ctx.signal.aborted||signal.aborted)throw new Error('CANCELLED');
   if(timer.aborted)throw new Error('TIMEOUT');
   throw error;
  }finally{try{void Promise.resolve(iterator?.return?.(undefined)).catch(()=>{});}catch{/* settled */}}
 }
 invalidate(){this.#generation++;this.#state='unavailable';}
}

/** Provider constraints are deliberately narrower than the authoritative host Zod schema. */
export const deviceConstraints={
 plan:Schema.object({properties:{action:Schema.enumString({enum:['tool','finish','clarify']}),tool:Schema.string(),argsJson:Schema.string(),reason:Schema.string(),answer:Schema.string(),citations:Schema.array({items:Schema.string()}),question:Schema.string()},optionalProperties:['tool','argsJson','reason','answer','citations','question']}),
 assessment:Schema.object({properties:{intent:Schema.string(),searchTerms:Schema.array({items:Schema.string()}),
 filters:Schema.array({items:Schema.object({properties:{field:Schema.string(),value:Schema.string()}})}),
 needsCurrentInfo:Schema.boolean(),needsTool:Schema.boolean(),sensitivity:Schema.string(),advisoryConfidence:Schema.integer(),rationale:Schema.string()}}),
 rewrite:Schema.object({properties:{question:Schema.string(),independent:Schema.boolean(),uncertain:Schema.boolean()}}),
 enum:Schema.enumString({enum:['chat','retrieve','calculate','extract','current-info','clarify']}),
};
