import type {FirebaseConfigResult} from '../../firebase/config';
import type {OperationContext} from '../contracts/runtime';
import type {DeviceAdapter,DeviceState} from './adapters/device';
import type {ModelResult} from './adapters/hybrid';

export interface LocalModelRelease{
 config:FirebaseConfigResult;
 /** Verified offline SDK initialization, installed model and no app-owned egress. */
 preparedOffline():boolean;
 current():boolean;
 structured():boolean;
}
export class DeviceHost{
 #device:DeviceAdapter|undefined;
 #dispose:(()=>Promise<void>)|undefined;
 #preparing=false;
 #generation=0;
 constructor(private readonly release:LocalModelRelease,private readonly current:(ctx:OperationContext)=>Promise<boolean>){}
 get state():DeviceState{return this.#device?.state??(this.release.preparedOffline()?'downloadable':'unavailable');}
 get enabled(){return this.release.current()&&this.release.preparedOffline();}
 async prepare(signal:AbortSignal,progress:(n:number)=>void){
  if(!this.enabled||!navigator.userActivation?.isActive||signal.aborted||this.#preparing)throw new Error('POLICY_DENIED');
  if(this.#device?.state==='ready')return;
  this.#preparing=true;const generation=this.#generation;
  try{
   const [{initializeApp,deleteApp},{getAI,GoogleAIBackend},{DeviceAdapter}]=await Promise.all([
    import('firebase/app'),import('firebase/ai'),import('./adapters/device')]);
   if(signal.aborted||generation!==this.#generation||!this.enabled||this.release.config.state!=='configured')throw new Error('POLICY_DENIED');
   const app=initializeApp(this.release.config.config,'vaultlens-device-'+crypto.randomUUID());
   this.#dispose=()=>deleteApp(app);
   const device=new DeviceAdapter(getAI(app,{backend:new GoogleAIBackend()}),{
    current:this.current,verified:()=>this.enabled,prepareAllowed:()=>this.enabled,
   });
   this.#device=device;await device.prepare(signal,progress);
   if(generation!==this.#generation||signal.aborted||!this.enabled)throw new Error('CANCELLED');
  }catch(error){await this.close();throw error;}
  finally{this.#preparing=false;}
 }
 async run(ctx:OperationContext,prompt:string,signal:AbortSignal,timeout:number):Promise<ModelResult>{
  const device=this.#device;if(!device||!this.enabled)throw new Error('MODEL_UNAVAILABLE');
  return device.run(ctx,prompt,signal,timeout);
 }
 async stream(ctx:OperationContext,text:string,signal:AbortSignal,timeout:number,chunk:(text:string)=>void|Promise<void>){
  const device=this.#device;if(!device||!this.enabled)throw new Error('MODEL_UNAVAILABLE');
  return device.stream(ctx,text,signal,timeout,chunk);
 }
 async close(){
  this.#generation++;this.#device?.invalidate();this.#device=undefined;
  const dispose=this.#dispose;this.#dispose=undefined;
  if(dispose)await dispose();
 }
}
