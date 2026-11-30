import {DEVICE_ONLY} from '../storage/db';
import type {KnowledgeDb} from '../storage/db';
import {payloadSourcesCurrent} from './eligible-retrieval';
import {disclosureReserved} from './disclosure-history';
import {digestBytes as aggregateDigest} from '../storage/transactions';
import {activeOperation,sameFence} from './epoch';
import type {RuntimeFence} from './epoch';
import type {StrictState} from './classification';
import type {AdmissionCoordinator,AdmissionRequest} from './egress';
import {isControlPayload} from './payload';
import type {FrozenPayload,Payload} from './payload';
import {TabCoordinator} from './tab-coordinator';
import type {EffectRequest,ScopedEffect} from './scoped-effect';
import {effectPurposeMatches} from './scoped-effect';
import {authorizeEffectData} from './effect-authority';
import type {ProtectedEffectAuthority} from './effect-authority';
import type {LiveRequest} from './live-consent';
import {abortable} from './stream';
import {configKilled} from './config-kill';
import {staticSetupDestination,STATIC_SETUP_KEY,createStaticSetupLease,staticSetupLeaseRemaining} from './static-setup';
import {readPayload} from './payload';

export type TeardownReceipt=Readonly<{epoch:number;allContextsClosed:boolean;strictShellReady:boolean}>;
export interface OnlineLifecycle {
 /** Group 08 provides verified teardown; no default success or SDK operation here. */
 teardown(epoch:number,signal:AbortSignal):Promise<TeardownReceipt>;
 canEnable():boolean;
 /** Synchronously stop local capture/queues and detach local runtime on invalidation. */
 disposeLocal?():void;
}
export type HostSession=Readonly<{fence:RuntimeFence;sessionId:string;chatId:string|null;
 configVersion:number;capabilityVersion:number;chatLocalOnly:boolean;transportVerified:boolean;
 activeOperation?:(ctx:AdmissionRequest['context'])=>boolean}>;
const candidateDigestCache=new WeakMap<FrozenPayload,string>();
export class StrictMode implements AdmissionCoordinator {
 #state:StrictState='STRICT_PENDING';
 #staticSetup=false;
 #setupLease:string|null=null;
 #epoch=-1;
 #tabs:TabCoordinator;
 #generation=0;
 #disposed=false;
 #requested:boolean|null=null;
 #reason:'TEARDOWN_PENDING'|'COORDINATION_UNAVAILABLE'|'FRESH_SESSION_REQUIRED'|null='TEARDOWN_PENDING';
 #reconcileAbort:AbortController|undefined;
 #recheckOrInvalidate=()=>{
  if(this.#disposed)return;
  if(!this.staticSetupActive){this.#changed();return;}
  const lease=this.#setupLease,epoch=this.#epoch,generation=this.#generation;
  void this.db.transaction('r',this.db.settings,async()=>{
   const state=await this.#tabs.read();
   const saved=(await this.db.settings.get(STATIC_SETUP_KEY))?.value;
   return !state.deviceOnly&&state.epoch===epoch&&saved===lease&&staticSetupLeaseRemaining(lease)>0;
  }).then(valid=>{
   if(!valid&&!this.#disposed&&this.#generation===generation)this.#changed();
  },()=>{
   if(!this.#disposed&&this.#generation===generation)this.#changed();
  });
 };
 #onPageShow=(event:PageTransitionEvent)=>{if(event.persisted)this.#changed();else this.#recheckOrInvalidate();};
 #wake=()=>{if(document.visibilityState==='visible')this.#recheckOrInvalidate();};
 #invalidate=()=>{
  this.#staticSetup=false;this.#setupLease=null;this.#generation++;this.#state='STRICT_PENDING';this.#epoch=-1;this.#requested=null;this.#reason='TEARDOWN_PENDING';
  this.#reconcileAbort?.abort();
  try{this.revoke();}finally{try{this.lifecycle.disposeLocal?.();}catch{/* remain closed */}}
 };
 #changed=()=>{
  if(this.#disposed)return;
  this.#invalidate();void this.reconcile();
 };
 private async reconcile():Promise<void>{
  const generation=this.#generation,controller=new AbortController();this.#reconcileAbort=controller;
  const timer=setTimeout(()=>controller.abort(),10000);
  try{
   const pref=await this.run(controller.signal,async()=>{
    const existing=(await this.db.settings.get(DEVICE_ONLY))?.value;
    if(typeof existing!=='boolean'){
     await this.db.transaction('rw',this.db.settings,async()=>{
      if(typeof (await this.db.settings.get(DEVICE_ONLY))?.value!=='boolean'){
       await this.db.settings.put({key:DEVICE_ONLY,value:true});
      }
     });
    }
    return this.db.transaction('r',this.db.settings,async()=>this.#tabs.read());
   });
   if(this.#disposed||this.#generation!==generation)return;
   this.#requested=pref.deviceOnly;
   const receipt=await abortable(this.lifecycle.teardown(pref.epoch,controller.signal),controller.signal);
   await this.run(controller.signal,async()=>{
    const latest=await this.#tabs.read();
    if(this.#disposed||this.#generation!==generation||latest.epoch!==pref.epoch||latest.deviceOnly!==pref.deviceOnly)return;
    if(pref.deviceOnly&&receipt.epoch===pref.epoch&&receipt.allContextsClosed&&receipt.strictShellReady){
     this.#epoch=pref.epoch;this.#state='STRICT_READY';this.#reason=null;
    }else this.#reason=pref.deviceOnly?'TEARDOWN_PENDING':'FRESH_SESSION_REQUIRED';
   });
  }catch{if(this.#generation===generation)this.#reason='COORDINATION_UNAVAILABLE';}
  finally{clearTimeout(timer);if(this.#reconcileAbort===controller)this.#reconcileAbort=undefined;}
 }
 constructor(private readonly db:KnowledgeDb,private readonly host:()=>HostSession,
  private readonly lifecycle:OnlineLifecycle,private readonly revoke:()=>void,
  private readonly protectedEffects?:ProtectedEffectAuthority){
  this.#tabs=new TabCoordinator(db,this.#changed);
  if(typeof window!=='undefined'){
   window.addEventListener('pageshow',this.#onPageShow);
   window.addEventListener('pagehide',this.#invalidate);
   window.addEventListener('online',this.#recheckOrInvalidate);
   window.addEventListener('offline',this.#changed);
   document.addEventListener('visibilitychange',this.#wake);
  }
  void this.reconcile();
 }
 get staticSetupLease():string|null{return this.staticSetupActive?this.#setupLease:null;}
 get staticSetupActive():boolean{return !this.#disposed&&this.#staticSetup&&this.#tabs.supported&&staticSetupLeaseRemaining(this.#setupLease)>0;}
 get state():StrictState{return this.#state;}
 get requestedDeviceOnly():boolean|null{return this.#requested;}
 get blockedReason(){return this.#reason;}
 get admittedEpoch():number|null{return this.#epoch<0?null:this.#epoch;}
 get canCoordinate():boolean{return this.#tabs.supported;}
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
   if(this.#generation===generation)this.#requested=true;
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
     this.#epoch=pref.epoch;this.#state='STRICT_READY';this.#reason=null;
    }
   });
  }catch{if(this.#generation===generation){this.#state='STRICT_PENDING';this.#epoch=-1;}}
  finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
  return this.#state;
 }
 async exit(explicit:boolean,signal:AbortSignal):Promise<StrictState>{
  if(explicit!==true||signal.aborted||this.#disposed||!this.#tabs.supported||!this.lifecycle.canEnable())return this.#state;
  if(this.#state==='ONLINE_ALLOWED')return this.#state;
  this.#invalidate();const generation=this.#generation;
  try{
   const pref=await this.#tabs.setPreference(false,signal);
   await this.run(signal,async()=>{
    const latest=await this.#tabs.read();
    if(this.#generation===generation&&!this.#disposed&&!latest.deviceOnly&&latest.epoch===pref.epoch&&this.lifecycle.canEnable()){
     this.#epoch=pref.epoch;this.#state='ONLINE_ALLOWED';this.#requested=false;this.#reason=null;
    }
   });
  }catch{if(this.#generation===generation)this.#invalidate();}
  return this.#state;
 }
 /** Fresh foreground admission at the existing durable epoch after an invalidation.
  * Never changes Device Only, reuses a consent grant, or admits a static setup lease.
  * Only available in an already-running tab after the previous lifecycle reconciled.
  */
 async resumeOnline(explicit:boolean,signal:AbortSignal):Promise<StrictState>{
  if(explicit!==true||signal.aborted||this.#disposed||this.#state!=='STRICT_PENDING'||
    this.#requested!==false||this.#reason!=='FRESH_SESSION_REQUIRED'||!this.lifecycle.canEnable())return this.#state;
  const generation=this.#generation;
  try{
   await this.run(signal,()=>this.db.transaction('r',this.db.settings,async()=>{
    const latest=await this.#tabs.read();
    if(this.#disposed||signal.aborted||this.#generation!==generation||latest.deviceOnly||
      await this.db.settings.get(STATIC_SETUP_KEY)||await configKilled(this.db)||
      !this.lifecycle.canEnable()||this.#reason!=='FRESH_SESSION_REQUIRED')throw new Error('POLICY_DENIED');
    this.#epoch=latest.epoch;this.#state='ONLINE_ALLOWED';this.#requested=false;this.#reason=null;
   }));
  }catch{if(this.#generation===generation)this.#invalidate();}
  return this.#state;
 }
 /** Explicit first-install setup only: no online SDK, inference, sync, or transfer admission. */
 async beginStaticSetup(explicit:boolean,signal:AbortSignal):Promise<number|null>{
  if(!explicit||signal.aborted||this.#disposed||this.#staticSetup||!this.#tabs.supported||this.#state==='ONLINE_ALLOWED')return null;
  this.#invalidate();const generation=this.#generation;
  try{
   const lease=createStaticSetupLease();
   const pref=await this.#tabs.setPreference(false,signal,true,lease);
   await this.run(signal,async()=>{
    const latest=await this.#tabs.read();
    if(!this.#disposed&&this.#generation===generation&&!latest.deviceOnly&&latest.epoch===pref.epoch&&staticSetupLeaseRemaining(lease)>0){
     this.#epoch=pref.epoch;this.#staticSetup=true;this.#setupLease=lease;this.#requested=false;
    }
   });
   return this.staticSetupActive?this.#epoch:null;
  }catch{return null;}
 }
 /** Account/profile/Vault lock revokes the runtime without changing the global preference. */
 async contextChanged(signal:AbortSignal):Promise<void>{
  this.#invalidate();
  try{await this.#tabs.invalidate(signal);if(!this.#disposed)await this.reconcile();}catch{/* Remain closed on durable failure. */}
 }
 private currentBinding(request:Pick<AdmissionRequest,'context'|'binding'>,staticOnly=false):boolean{
  try{
   const host=this.host(),binding=request.binding;
   return !this.#disposed&&this.#tabs.supported&&(staticOnly?this.staticSetupActive:(this.#state==='ONLINE_ALLOWED'&&host.transportVerified===true&&this.lifecycle.canEnable()))&&this.#epoch===binding.fence.policyEpoch&&
    activeOperation(request.context,host.fence)&&(host.activeOperation?.(request.context)??false)&&sameFence(binding.fence,host.fence)&&
    host.sessionId===binding.sessionId&&host.chatId===binding.chatId&&host.configVersion===binding.configVersion&&
    host.capabilityVersion===binding.capabilityVersion&&request.context.configVersion===binding.configVersion&&
    request.context.capabilityVersion===binding.capabilityVersion;
  }catch{return false;}
 }
 current(request:AdmissionRequest):boolean{
  try{
   if(this.#staticSetup){const p=readPayload(request.candidate);return this.currentBinding(request,true)&&request.context.purpose==='probe'&&
    request.binding.sources.length===0&&p.purpose==='asset-setup'&&p.backend==='static-build'&&p.project==='local-shell'&&p.model==='static-v1'&&
    isControlPayload(p)&&staticSetupDestination(p.destination,location.origin);}
   return this.currentBinding(request)&&(request.context.purpose==='probe'||
   (request.context.purpose==='infer'&&this.host().chatLocalOnly===false));}catch{return false;}
 }
 currentLive(request:LiveRequest):boolean{
  try{return this.currentBinding(request)&&request.context.purpose==='infer'&&request.binding.sources.length===0&&
   this.host().chatLocalOnly===false;}catch{return false;}
 }
 async authorizeLive(request:LiveRequest):Promise<boolean>{
  try{
   if(!this.currentLive(request))return false;
   const pref=await this.db.transaction('r',this.db.settings,async()=>this.#tabs.read());
   return !pref.deviceOnly&&pref.epoch===request.binding.fence.policyEpoch&&!await configKilled(this.db)&&this.currentLive(request);
  }catch{return false;}
 }
 currentEffect(request:EffectRequest):boolean{
  return this.currentBinding(request)&&['probe','sync','export'].includes(request.context.purpose);
 }
 async authorizeEffect(request:EffectRequest,effect:ScopedEffect):Promise<boolean>{
  try{
   if(!this.currentEffect(request)||!effectPurposeMatches(request.context,effect))return false;
   return await this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.mutationJournal,
    this.db.vaultEnvelopes,this.db.outbox,this.db.receipts,this.db.budgets],async()=>{
    const current=await this.#tabs.read();
    return !current.deviceOnly&&current.epoch===request.binding.fence.policyEpoch&&
     !await configKilled(this.db)&&await authorizeEffectData(this.db,request,effect,this.protectedEffects)&&this.currentEffect(request);
   });
  }catch{return false;}
 }
 async authorize(request:AdmissionRequest,payload:Payload):Promise<boolean>{
  try{
   if(!this.current(request))return false;
   if(request.context.purpose==='probe'){
    if(!isControlPayload(payload)||request.binding.sources.length!==0)return false;
   }else if(!['inference','grounding','tool-followup'].includes(payload.purpose))return false;
   const resultDisclosure=payload.purpose==='tool-followup'&&payload.tools.some(t=>t.name==='public_aggregate')&&payload.toolResults.length>0;
   let payloadHash:string|null=null;
   if(resultDisclosure){
    const cached=candidateDigestCache.get(request.candidate);
    if(cached!==undefined){
     payloadHash=cached;
    }else{
     payloadHash=await aggregateDigest(new TextEncoder().encode(request.candidate.serialized));
     candidateDigestCache.set(request.candidate,payloadHash);
    }
   }
   return await this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.budgets],async()=>{
    const state=await this.#tabs.read();
    if(state.deviceOnly||state.epoch!==request.binding.fence.policyEpoch||
     (payload.purpose!=='config'&&await configKilled(this.db)))return false;
    if(this.#staticSetup)return payload.purpose==='asset-setup'&&this.#setupLease!==null&&
     (await this.db.settings.get(STATIC_SETUP_KEY))?.value===this.#setupLease&&this.current(request);
    return (!resultDisclosure||!!payloadHash&&await disclosureReserved(this.db,request.context,payloadHash))&&
     await payloadSourcesCurrent(this.db,request.context,request.binding.sources,payload)&&this.current(request);
   });
  }catch{return false;}
 }
 close():void{
  this.#disposed=true;this.#invalidate();this.#tabs.close();
  if(typeof window!=='undefined'){
   window.removeEventListener('pageshow',this.#onPageShow);
   window.removeEventListener('pagehide',this.#invalidate);
   window.removeEventListener('online',this.#recheckOrInvalidate);
   window.removeEventListener('offline',this.#changed);
   document.removeEventListener('visibilitychange',this.#wake);
  }
 }
}
