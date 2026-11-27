import type {FirebaseConfigResult} from '../../firebase/config';
import type {OperationContext} from '../contracts/runtime';
import type {DeviceAdapter,DeviceState,DevicePrompt} from './adapters/device';
import type {ModelResult} from './adapters/hybrid';

export interface LocalModelRelease{
 config:FirebaseConfigResult;
 /** Verified offline SDK initialization, installed model and no app-owned egress. */
 preparedOffline():boolean;
 current():boolean;
 structured():boolean;
 image?():boolean;
 /** Independently authorized synthetic model download, not an inference grant. */
 onlinePreparation?:Readonly<{destination:string;current():boolean}>;
}
export class DeviceHost{
 #device:DeviceAdapter|undefined;
 #structured=new Map<'plan'|'assessment'|'rewrite'|'enum',DeviceAdapter>();
 #dispose:(()=>Promise<void>)|undefined;
 #preparing=false;
 #generation=0;
 constructor(private readonly release:LocalModelRelease,private readonly current:(ctx:OperationContext)=>Promise<boolean>){}
 get busy(){return this.#preparing;}
 get state():DeviceState{return this.#device?.state??(this.release.preparedOffline()?'downloadable':'unavailable');}
 get downloadAvailable(){return this.release.current()&&this.release.onlinePreparation?.current()===true;}
 get enabled(){return this.release.current()&&this.release.preparedOffline();}
 async prepare(signal:AbortSignal,progress:(n:number)=>void,onlineSetup=false){
  const allowed=()=>this.enabled||(onlineSetup&&this.downloadAvailable&&!signal.aborted);
  if(!allowed()||!navigator.userActivation?.isActive||signal.aborted||this.#preparing)throw new Error('POLICY_DENIED');
  if(this.#device?.state==='ready')return;
  this.#preparing=true;const generation=this.#generation;
  try{
   const [{initializeApp,deleteApp},{getAI,GoogleAIBackend},{DeviceAdapter,deviceConstraints}]=await Promise.all([
    import('firebase/app'),import('firebase/ai'),import('./adapters/device')]);
   if(signal.aborted||generation!==this.#generation||!allowed()||this.release.config.state!=='configured')throw new Error('POLICY_DENIED');
   const app=initializeApp(this.release.config.config,'vaultlens-device-'+crypto.randomUUID());
   this.#dispose=()=>deleteApp(app);
   const ai=getAI(app,{backend:new GoogleAIBackend()});
   const authority={current:this.current,verified:()=>this.enabled,prepareAllowed:allowed};
   const device=new DeviceAdapter(ai,authority);
   this.#device=device;
   const preparing=[device.prepare(signal,progress)];
   if(this.release.structured())for(const kind of ['plan','assessment','rewrite','enum'] as const){
    const constrained=new DeviceAdapter(ai,authority,{promptOptions:{responseConstraint:deviceConstraints[kind]}});
    this.#structured.set(kind,constrained);preparing.push(constrained.prepare(signal,()=>{}));
   }
   await Promise.all(preparing);
   if(generation!==this.#generation||signal.aborted||!allowed())throw new Error('CANCELLED');
  }catch(error){await this.close();throw error;}
  finally{this.#preparing=false;}
 }
 async run(ctx:OperationContext,prompt:DevicePrompt,signal:AbortSignal,timeout:number):Promise<ModelResult>{
  const device=this.#device;if(!device||!this.enabled)throw new Error('MODEL_UNAVAILABLE');
  return device.run(ctx,prompt,signal,timeout);
 }
 async runStructured(ctx:OperationContext,kind:'plan'|'assessment'|'rewrite'|'enum',prompt:string,signal:AbortSignal,timeout:number){
  const device=this.#structured.get(kind);
  if(!device||!this.release.structured()||!this.enabled)throw new Error('MODEL_UNAVAILABLE');
  return device.run(ctx,prompt,signal,timeout);
 }
 async stream(ctx:OperationContext,text:string,signal:AbortSignal,timeout:number,chunk:(text:string)=>void|Promise<void>){
  const device=this.#device;if(!device||!this.enabled)throw new Error('MODEL_UNAVAILABLE');
  return device.stream(ctx,text,signal,timeout,chunk);
 }
 async close(){
  this.#generation++;this.#device?.invalidate();this.#device=undefined;for(const model of this.#structured.values())model.invalidate();this.#structured.clear();
  const dispose=this.#dispose;this.#dispose=undefined;
  if(dispose)await dispose();
 }
}
