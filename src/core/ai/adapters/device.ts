import {getGenerativeModel,InferenceMode} from 'firebase/ai';
import type {AI} from 'firebase/ai';
import type {OperationContext} from '../../contracts/runtime';
import {remainingMs} from '../../contracts/runtime';
import {abortable} from '../../policy/stream';
import {generate,checkSignal} from './hybrid';
import type {Model} from './hybrid';

type DeviceOptions=Parameters<typeof getGenerativeModel>[1];
export type DevicePrompt=string|{text:string;image:{mimeType:'image/png'|'image/jpeg';data:string}};
export type DeviceState='unavailable'|'downloadable'|'downloading'|'ready'|'error';
export interface DeviceAuthority{
 current(ctx:OperationContext):Promise<boolean>;
 verified():boolean;
 prepareAllowed():boolean;
}
export class DeviceAdapter{
 #model:Model;#state:DeviceState='unavailable';#generation=0;
 constructor(ai:AI,private readonly authority:DeviceAuthority,onDeviceParams?:DeviceOptions['onDeviceParams']){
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
 async run(ctx:OperationContext,prompt:DevicePrompt){
  if(!this.authority.verified()||this.#state!=='ready'||!await this.authority.current(ctx))throw new Error('MODEL_UNAVAILABLE');
  checkSignal(ctx.signal);const generation=this.#generation;
  const text=typeof prompt==='string'?prompt:prompt.text;
  if(typeof text!=='string'||!text.trim()||new TextEncoder().encode(text).length>32768)throw new Error('INVALID_INPUT');
  let input:Parameters<Model['generateContent']>[0]=text;
  if(typeof prompt!=='string'){
   const {mimeType,data}=prompt.image;
   if(!['image/jpeg','image/png'].includes(mimeType)||data.length>180000||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data))throw new Error('INVALID_INPUT');
   const bytes=atob(data);
   if(btoa(bytes)!==data||(mimeType==='image/png'?!bytes.startsWith('\x89PNG\r\n\x1a\n'):!bytes.startsWith('\xff\xd8\xff')))throw new Error('INVALID_INPUT');
   input=[{text},{inlineData:{mimeType,data}}];
  }
  const timeout=Math.min(60000,remainingMs(ctx));if(timeout<=0)throw new Error('TIMEOUT');
  const result=await abortable(generate(this.#model,'ONLY_ON_DEVICE',input,ctx.signal,timeout),ctx.signal);
  if(generation!==this.#generation||!await this.authority.current(ctx)||ctx.signal.aborted)throw new Error('STALE_OPERATION');
  return result;
 }
 invalidate(){this.#generation++;this.#state='unavailable';}
}
