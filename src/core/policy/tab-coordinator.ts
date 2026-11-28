import {ADMISSION_LOCK,POLICY_CHANNEL} from '../storage/writer-lock';
import {DEVICE_ONLY} from '../storage/db';
import type {KnowledgeDb} from '../storage/db';
import {STATIC_SETUP_KEY} from './static-setup';
import {readEpoch,bumpEpoch} from '../storage/transactions';

export type DurablePreference=Readonly<{deviceOnly:boolean;epoch:number}>;
export class TabCoordinator {
 #channel:BroadcastChannel|undefined;
 #closed=false;
 constructor(private readonly db:KnowledgeDb,onInvalidate:(source?:string)=>void){
  if(typeof BroadcastChannel==='function'){
   this.#channel=new BroadcastChannel(POLICY_CHANNEL);
   this.#channel.onmessage=event=>{
    const source=(event.data as {source?:unknown}|null|undefined)?.source;
    onInvalidate(typeof source==='string'?source:undefined);
   };
  }
 }
 get supported():boolean{return !this.#closed&&!!globalThis.navigator?.locks&&!!this.#channel;}
 async run<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{
  if(this.#closed||!globalThis.navigator?.locks||signal.aborted)throw new Error('POLICY_DENIED');
  const controller=new AbortController(),abort=()=>controller.abort();
  signal.addEventListener('abort',abort,{once:true});
  const timeout=setTimeout(abort,5000);
  try{
   if(signal.aborted)abort();
   return await navigator.locks.request(ADMISSION_LOCK,{mode:'exclusive',signal:controller.signal},()=>{
    clearTimeout(timeout);
    if(this.#closed||controller.signal.aborted)throw new Error('POLICY_DENIED');
    return work();
   });
  }finally{clearTimeout(timeout);signal.removeEventListener('abort',abort);}
 }
 /** Caller owns the origin admission lock. */
 async read():Promise<DurablePreference>{
  const value=(await this.db.settings.get(DEVICE_ONLY))?.value;
  if(typeof value!=='boolean')throw new Error('POLICY_DENIED');
  return {deviceOnly:value,epoch:await readEpoch(this.db)};
 }
 async setPreference(deviceOnly:boolean,signal:AbortSignal,expected?:boolean,setupLease?:string):Promise<DurablePreference>{
  const result=await this.run(signal,()=>this.db.transaction('rw',this.db.settings,async()=>{
   const current=await this.read();
   if(expected!==undefined&&current.deviceOnly!==expected)throw new Error('POLICY_DENIED');
   const epoch=await bumpEpoch(this.db,current.epoch);
   await this.db.settings.put({key:DEVICE_ONLY,value:deviceOnly});
   if(!deviceOnly&&setupLease)await this.db.settings.put({key:STATIC_SETUP_KEY,value:setupLease});
   else await this.db.settings.delete(STATIC_SETUP_KEY);
   return {deviceOnly,epoch};
  }));
  // Notification only. No cached permission or message can replace a durable read.
  this.#channel?.postMessage({type:'invalidate'});
  return result;
 }
 async invalidate(signal:AbortSignal):Promise<void>{
  await this.run(signal,()=>this.db.transaction('rw',this.db.settings,async()=>{
   const state=await this.read();await bumpEpoch(this.db,state.epoch);
  }));
  this.#channel?.postMessage({type:'invalidate'});
 }
 close():void{this.#closed=true;this.#channel?.close();}
}
