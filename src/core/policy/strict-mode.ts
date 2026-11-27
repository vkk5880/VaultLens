import type {KnowledgeDb} from '../storage/db';
import {source} from '../contracts/domain';
import {bumpEpoch} from '../storage/transactions';
import {currentLineage} from '../knowledge/lineage';
import {validateSourceLocator} from '../knowledge/provenance';
import {activeOperation,sameFence} from './epoch';
import type {RuntimeFence} from './epoch';
import type {StrictState} from './classification';
import type {AdmissionCoordinator,AdmissionRequest} from './egress';
import type {Payload} from './payload';
import {TabCoordinator} from './tab-coordinator';

export type TeardownReceipt=Readonly<{epoch:number;allContextsClosed:boolean;strictShellReady:boolean}>;
export interface OnlineLifecycle {
 /** Group 08 provides verified teardown; no default success or SDK operation here. */
 teardown(epoch:number,signal:AbortSignal):Promise<TeardownReceipt>;
 canEnable():boolean;
}
export type HostSession=Readonly<{fence:RuntimeFence;sessionId:string;chatId:string|null;
 configVersion:number;capabilityVersion:number;chatLocalOnly:boolean;transportVerified:boolean}>;
export class StrictMode implements AdmissionCoordinator {
 #state:StrictState='STRICT_PENDING';
 #epoch=-1;
 #tabs:TabCoordinator;
 #generation=0;
 #disposed=false;
 #invalidate=()=>{
  this.#generation++;this.#state='STRICT_PENDING';this.#epoch=-1;this.revoke();
 };
 constructor(private readonly db:KnowledgeDb,private readonly host:()=>HostSession,
  private readonly lifecycle:OnlineLifecycle,private readonly revoke:()=>void){
  this.#tabs=new TabCoordinator(db,this.#invalidate);
  if(typeof window!=='undefined'){
   window.addEventListener('pageshow',this.#invalidate);
   window.addEventListener('pagehide',this.#invalidate);
   window.addEventListener('online',this.#invalidate);
   window.addEventListener('offline',this.#invalidate);
  }
 }
 get state():StrictState{return this.#state;}
 run<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>{return this.#tabs.run(signal,work);}
 /** Boot always starts closed. Never infer online permission from a saved preference. */
 async boot(signal:AbortSignal):Promise<StrictState>{return this.enter(signal);}
 async enter(signal:AbortSignal):Promise<StrictState>{
  this.#invalidate();
  const generation=this.#generation;
  const controller=new AbortController(),abort=()=>controller.abort();
  signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,10000);
  try{
   if(signal.aborted)abort();
   const pref=await this.#tabs.setPreference(true,controller.signal);
   this.revoke();
   const receipt=await new Promise<TeardownReceipt>((resolve,reject)=>{
    const stop=()=>reject(new Error('CANCELLED'));
    controller.signal.addEventListener('abort',stop,{once:true});
    this.lifecycle.teardown(pref.epoch,controller.signal).then(resolve,reject)
     .finally(()=>controller.signal.removeEventListener('abort',stop)).catch(()=>{});
    if(controller.signal.aborted)stop();
   });
   await this.run(controller.signal,async()=>{
    const current=await this.#tabs.read();
    if(!this.#disposed&&this.#generation===generation&&current.deviceOnly&&current.epoch===pref.epoch&&
     receipt.epoch===pref.epoch&&receipt.allContextsClosed===true&&receipt.strictShellReady===true){
     this.#epoch=pref.epoch;this.#state='STRICT_READY';
    }
   });
  }catch{this.#state='STRICT_PENDING';this.#epoch=-1;}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
  return this.#state;
 }
 async exit(explicit:boolean,signal:AbortSignal):Promise<StrictState>{
  if(explicit!==true||this.#state!=='STRICT_READY'||this.#disposed||!this.lifecycle.canEnable())return this.#state;
  this.#invalidate();const generation=this.#generation;
  try{
   const pref=await this.#tabs.setPreference(false,signal);
   await this.run(signal,async()=>{
    const latest=await this.#tabs.read();
    if(this.#generation===generation&&!this.#disposed&&!latest.deviceOnly&&latest.epoch===pref.epoch&&this.lifecycle.canEnable()){
     this.#epoch=pref.epoch;this.#state='ONLINE_ALLOWED';
    }
   });
  }catch{this.#invalidate();}
  return this.#state;
 }
 /** Account/profile/Vault lock revokes the runtime without changing the global preference. */
 async contextChanged(signal:AbortSignal):Promise<void>{
  this.#invalidate();
  try{await this.run(signal,()=>this.db.transaction('rw',this.db.settings,async()=>{
   const current=await this.#tabs.read();
   await bumpEpoch(this.db,current.epoch);
  }));}catch{/* Remain closed on durable failure. */}
 }
 current(request:AdmissionRequest):boolean{
  try{
   const host=this.host(),binding=request.binding;
   return !this.#disposed&&this.#state==='ONLINE_ALLOWED'&&this.#epoch===binding.fence.policyEpoch&&
    host.transportVerified===true&&this.lifecycle.canEnable()&&host.chatLocalOnly===false&&
    activeOperation(request.context,host.fence)&&sameFence(binding.fence,host.fence)&&
    host.sessionId===binding.sessionId&&host.chatId===binding.chatId&&host.configVersion===binding.configVersion&&
    host.capabilityVersion===binding.capabilityVersion&&request.context.configVersion===binding.configVersion&&
    request.context.capabilityVersion===binding.capabilityVersion&&request.context.purpose==='infer';
  }catch{return false;}
 }
 async authorize(request:AdmissionRequest,payload:Payload):Promise<boolean>{
  try{
   if(!this.current(request)||!['inference','grounding','tool-followup'].includes(payload.purpose))return false;
   return await this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.mutationJournal],async()=>{
    const state=await this.#tabs.read();
    if(state.deviceOnly||state.epoch!==request.binding.fence.policyEpoch)return false;
    const parsed=source.array().max(20).safeParse(request.binding.sources);
    if(!parsed.success)return false;
    for(const ref of parsed.data){
     if(ref.profileId!==request.context.profileId)return false;
     const row=await this.db.normalRecords.get([ref.profileId,ref.id]);
     if(!row||row.value.metadata.revision!==ref.revision||row.value.metadata.policy.version!==ref.policyVersion||
      !validateSourceLocator(row.value,ref))return false;
     const blocked=await this.db.mutationJournal.where('[profileId+id]').equals([ref.profileId,ref.id])
      .filter(j=>j.kind==='transition'&&j.state!=='CLEANED').first();
     if(blocked)return false;
     const policy=await currentLineage(this.db,row.value.metadata);
     if(!policy||policy.storage!=='NORMAL'||policy.egress!=='APPROVED_CLOUD')return false;
    }
    return this.current(request);
   });
  }catch{return false;}
 }
 close():void{
  this.#disposed=true;this.#invalidate();this.#tabs.close();
  if(typeof window!=='undefined'){
   window.removeEventListener('pageshow',this.#invalidate);
   window.removeEventListener('pagehide',this.#invalidate);
   window.removeEventListener('online',this.#invalidate);
   window.removeEventListener('offline',this.#invalidate);
  }
 }
}
