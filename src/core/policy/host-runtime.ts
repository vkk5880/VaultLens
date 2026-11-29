import {createOperation} from '../contracts/runtime';
import type {OperationContext} from '../contracts/runtime';
import {identity,revision} from '../contracts/domain';
import type {Source} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import {readEpoch} from '../storage/transactions';
import {ConsentStore,snapshotBinding} from './consent';
import type {GrantBinding,ReviewApproval} from './consent';
import {ReviewSession} from './review-session';
import {EgressBroker} from './dispatch';
import type {TransportAdapter} from './egress';
import type {Payload} from './payload';
import {Revocation} from './revocation';
import {StrictMode} from './strict-mode';
import type {OnlineLifecycle,HostSession} from './strict-mode';
import {sameFence,advanceGeneration} from './epoch';
import type {RuntimeFence} from './epoch';
import {LocalAudit} from '../telemetry/audit';
import {payloadSourcesCurrent,EligibleScope} from './eligible-retrieval';
import type {RetrievalApproval} from './eligible-retrieval';
import {KnowledgeRepository} from '../knowledge/repository';
import {retrieveApprovedPublic} from '../knowledge/cloud-retrieval';
import {EffectConsent,freezeEffect,readEffect} from './scoped-effect';
import type {EffectAdapter,EffectApproval,ScopedEffect,EffectRequest} from './scoped-effect';
import type {ProtectedEffectAuthority} from './effect-authority';
import {LiveConsentStore} from './live-consent';
import type {LiveAdapter,LiveApproval,LiveRequest} from './live-consent';

type RuntimeIdentity=Readonly<{profileId:string;accountGeneration:number;unlockGeneration:number;
 configVersion:number;capabilityVersion:number;chatId:string|null;chatLocalOnly:boolean}>;
export interface PrivacyRuntimeDependencies {
 lifecycle:OnlineLifecycle;
 adapters:ReadonlyMap<string,TransportAdapter>;
 /** Actual verified capability and provider policy from Group 04/08/11. */
 transportVerified():boolean;
 verifyPublic(payload:Payload,binding:GrantBinding):Promise<Omit<ReviewApproval,'humanConfirmed'>|null>;
 effects?:Readonly<{adapters:ReadonlyMap<string,EffectAdapter>;authority:ProtectedEffectAuthority;
  verify(effect:ScopedEffect,binding:GrantBinding):Promise<Omit<EffectApproval,'humanConfirmed'>|null>}>;
 live?:Readonly<{adapters:ReadonlyMap<string,LiveAdapter>;verify(input:unknown,binding:GrantBinding):Promise<Omit<LiveApproval,'humanConfirmed'>|null>}>;
 onInvalidate():void;
}
export class PrivacyRuntime {
 #sessionId=crypto.randomUUID();
 #runtimeGeneration=0;
 #epoch=0;
 #identity:RuntimeIdentity;
 #active=new Map<OperationContext,{controller:AbortController;dispose:()=>void}>();
 #closed=false;
 readonly grants=new ConsentStore();
 readonly effectGrants=new EffectConsent();
 readonly liveGrants=new LiveConsentStore();
 readonly revocation=new Revocation();
 readonly audit:LocalAudit;
 readonly strict:StrictMode;
 readonly broker:EgressBroker;
 readonly review:ReviewSession;
 constructor(private readonly db:KnowledgeDb,initial:RuntimeIdentity,private readonly deps:PrivacyRuntimeDependencies){
  this.#identity=this.validateIdentity(initial);
  this.audit=new LocalAudit(db);
  this.strict=new StrictMode(db,()=>this.host(),deps.lifecycle,()=>this.invalidateLocal(),deps.effects?.authority);
  this.broker=new EgressBroker(this.strict,this.grants,this.revocation,this.audit,deps.adapters,deps.effects?{grants:this.effectGrants,adapters:deps.effects.adapters,
   authorize:(request,effect)=>this.strict.authorizeEffect(request,effect),current:request=>this.strict.currentEffect(request)}:undefined,deps.live?{grants:this.liveGrants,adapters:deps.live.adapters,
   authorize:request=>this.strict.authorizeLive(request),current:request=>this.strict.currentLive(request)}:undefined);
  this.review=new ReviewSession(this.grants,{
   current:(ctx,binding)=>this.current(ctx,binding)&&this.strict.state==='ONLINE_ALLOWED'&&this.deps.transportVerified(),
   verify:async(ctx,binding,payload)=>{
    if(!this.current(ctx,binding))return null;
    const verified=await deps.verifyPublic(payload,binding);
    if(!verified||!this.current(ctx,binding))return null;
    const eligible=await this.strict.run(ctx.signal,()=>db.transaction('r',[db.settings,db.normalRecords,db.mutationJournal],async()=>
     await payloadSourcesCurrent(db,ctx,binding.sources,payload)&&this.current(ctx,binding)));
    return eligible?verified:null;
   },
  },token=>this.broker.cancelGrant(token));
 }
 private validateIdentity(input:RuntimeIdentity):RuntimeIdentity {
  identity.parse(input.profileId);
  if(input.chatId!==null)identity.parse(input.chatId);
  revision.parse(input.configVersion);revision.parse(input.capabilityVersion);
  if(![input.accountGeneration,input.unlockGeneration].every(n=>Number.isSafeInteger(n)&&n>=0)||
   typeof input.chatLocalOnly!=='boolean')throw new Error('INVALID_INPUT');
  return Object.freeze({...input});
 }
 private fence():RuntimeFence{
  return Object.freeze({profileId:this.#identity.profileId,accountGeneration:this.#identity.accountGeneration,
   unlockGeneration:this.#identity.unlockGeneration,runtimeGeneration:this.#runtimeGeneration,policyEpoch:this.#epoch});
 }
 private host():HostSession{
  return {fence:this.fence(),sessionId:this.#sessionId,chatId:this.#identity.chatId,
   configVersion:this.#identity.configVersion,capabilityVersion:this.#identity.capabilityVersion,
   chatLocalOnly:this.#identity.chatLocalOnly,transportVerified:!this.#closed&&this.deps.transportVerified(),
   activeOperation:ctx=>this.#active.has(ctx)};
 }
 private invalidateLocal():void{
  this.#runtimeGeneration=advanceGeneration(this.#runtimeGeneration);
  this.#sessionId=crypto.randomUUID();
  for(const ctx of [...this.#active.keys()])this.finish(ctx);
  this.review?.close();this.broker?.revoke();
  try{this.deps.onInvalidate();}catch{/* broker and grants are already closed */}
 }
 /** Set the expected next account generation only while no online session or operation is admitted. */
 prepareAccountGeneration(generation:number){
  if(this.#closed||this.#active.size||this.strict.state==='ONLINE_ALLOWED'||this.strict.staticSetupActive||
   generation<=this.#identity.accountGeneration||!Number.isSafeInteger(generation))throw new Error('POLICY_DENIED');
  this.#identity=this.validateIdentity({...this.#identity,accountGeneration:generation});
 }
 /** Bind a newly unlocked Vault generation before issuing any protected sync effect.
  * Lock still advances the durable epoch and disposes the session. No prior grant survives.
  */
 prepareUnlockGeneration(generation:number){
  if(this.#closed||this.#active.size||this.strict.state!=='ONLINE_ALLOWED'||!Number.isSafeInteger(generation)||
   generation<this.#identity.unlockGeneration)throw new Error('POLICY_DENIED');
  if(generation===this.#identity.unlockGeneration)return;
  this.grants.revokeAll();this.effectGrants.revokeAll();this.liveGrants.revokeAll();this.review.close();this.broker.revoke();
  this.#sessionId=crypto.randomUUID();
  this.#identity=this.validateIdentity({...this.#identity,unlockGeneration:generation});
 }
 async boot(signal:AbortSignal){
  const state=await this.strict.boot(signal);
  const epoch=this.strict.admittedEpoch;
  if(state==='STRICT_READY'&&epoch!==null)this.#epoch=epoch;
  return state;
 }
 async enterStrict(signal:AbortSignal){
  const state=await this.strict.enter(signal);
  const epoch=this.strict.admittedEpoch;
  if(state==='STRICT_READY'&&epoch!==null)this.#epoch=epoch;
  return state;
 }
 async beginStaticSetup(explicit:boolean,signal:AbortSignal):Promise<boolean>{
  const epoch=await this.strict.beginStaticSetup(explicit,signal);
  if(epoch===null)return false;
  this.#epoch=epoch;return true;
 }
 async allowOnline(explicit:boolean,signal:AbortSignal){
  const state=await this.strict.exit(explicit,signal);
  if(state==='ONLINE_ALLOWED'){
   const epoch=this.strict.admittedEpoch;
   if(epoch===null)throw new Error('POLICY_DENIED');
   this.#epoch=epoch;
  }
  return state;
 }
 async resumeOnline(explicit:boolean,signal:AbortSignal){
  const state=await this.strict.resumeOnline(explicit,signal);
  if(state==='ONLINE_ALLOWED'){
   const epoch=this.strict.admittedEpoch;if(epoch===null)throw new Error('POLICY_DENIED');
   this.#epoch=epoch;
  }
  return state;
 }
 /** Changes to profile, lock, chat, config or capability close all previous operations. */
 /** Explicit foreground chat selection preserves account and unlock generations. */
 async selectInferenceChat(chatId:string|null,localOnly:boolean,configVersion:number,signal:AbortSignal){
  return this.changeContext({...this.#identity,chatId,chatLocalOnly:localOnly,configVersion},signal);
 }
 async changeContext(next:RuntimeIdentity,signal:AbortSignal){
  const value=this.validateIdentity(next);
  if(value.accountGeneration<this.#identity.accountGeneration||value.unlockGeneration<this.#identity.unlockGeneration)
   throw new Error('POLICY_DENIED');
  this.#identity=value;
  await this.strict.contextChanged(signal);
 }
 async operation(purpose:OperationContext['purpose'],durationMs:number,signal?:AbortSignal):Promise<OperationContext>{
  if(this.#closed||this.#active.size>=32||signal?.aborted)throw new Error('POLICY_DENIED');
  if(!['infer','probe','retrieve','mutate','capture','sync','export'].includes(purpose))throw new Error('INVALID_INPUT');
  const expected=this.fence();
  const durable=await readEpoch(this.db);
  if(this.#closed||!sameFence(expected,this.fence())||signal?.aborted)throw new Error('STALE_OPERATION');
  if(this.#active.size>=32)throw new Error('POLICY_DENIED');
  if(durable!==this.#epoch){
   if(this.strict.state==='ONLINE_ALLOWED'||this.strict.staticSetupActive){
    await this.strict.contextChanged(signal??new AbortController().signal);
    throw new Error('STALE_OPERATION');
   }
   this.invalidateLocal();this.#epoch=durable;
  }
  const controller=new AbortController();
  const combined=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
  const ctx=createOperation({operationId:crypto.randomUUID(),profileId:this.#identity.profileId,policyEpoch:this.#epoch,
   configVersion:this.#identity.configVersion,capabilityVersion:this.#identity.capabilityVersion,purpose},durationMs,combined);
  const finish=()=>this.finish(ctx);
  const timer=setTimeout(finish,Math.max(0,ctx.deadline-performance.now()));
  this.#active.set(ctx,{controller,dispose:()=>{clearTimeout(timer);ctx.signal.removeEventListener('abort',finish);}});
  ctx.signal.addEventListener('abort',finish,{once:true});
  if(ctx.signal.aborted){this.finish(ctx);throw new Error('CANCELLED');}
  return ctx;
 }
 binding(ctx:OperationContext,sources:readonly Source[]):GrantBinding{
  const host=this.host();
  const binding=snapshotBinding({fence:host.fence,sessionId:host.sessionId,chatId:host.chatId,
   configVersion:host.configVersion,capabilityVersion:host.capabilityVersion,sources});
  if(!this.current(ctx,binding))throw new Error('POLICY_DENIED');
  return binding;
 }
 current(ctx:OperationContext,binding:GrantBinding):boolean{
  const host=this.host();
  return !this.#closed&&this.#active.has(ctx)&&!ctx.signal.aborted&&performance.now()<ctx.deadline&&
   ctx.profileId===host.fence.profileId&&ctx.policyEpoch===host.fence.policyEpoch&&
   ctx.configVersion===host.configVersion&&ctx.capabilityVersion===host.capabilityVersion&&
   sameFence(binding.fence,host.fence)&&binding.sessionId===host.sessionId&&binding.chatId===host.chatId&&
   binding.configVersion===host.configVersion&&binding.capabilityVersion===host.capabilityVersion;
 }
 async retrievePublic(ctx:OperationContext,selected:readonly Source[],query:string,approval:RetrievalApproval){
  const binding=this.binding(ctx,selected);
  if(this.strict.state!=='ONLINE_ALLOWED'||this.#identity.chatLocalOnly||!this.deps.transportVerified())throw new Error('POLICY_DENIED');
  const scope=new EligibleScope(ctx,binding.fence,binding.sources,query,approval);
  const current=()=>this.current(ctx,binding)&&this.strict.state==='ONLINE_ALLOWED'&&!this.#identity.chatLocalOnly;
  const repo=new KnowledgeRepository(this.db,{current:candidate=>candidate===ctx&&current(),
   allows:(candidate,meta,operation,effective)=>candidate===ctx&&current()&&operation==='read'&&
    meta.profileId===ctx.profileId&&effective.storage==='NORMAL'&&effective.egress==='APPROVED_CLOUD',
   allowsCloudScope:(candidate,refs,text)=>candidate===ctx&&current()&&scope.allows(candidate,this.fence(),refs,text)});
  try{return await retrieveApprovedPublic(repo,ctx,binding.sources,query);}finally{scope.revoke();}
 }
 async approveEffect(ctx:OperationContext,binding:GrantBinding,input:unknown,maxBytes:number,confirmed:boolean):Promise<EffectRequest|null>{
  if(confirmed!==true||!this.deps.effects||!this.current(ctx,binding)||this.strict.state!=='ONLINE_ALLOWED')return null;
  try{
   const candidate=freezeEffect(input,maxBytes),scope=snapshotBinding(binding),effect=readEffect(candidate);
   const evidence=await this.deps.effects.verify(effect,scope);
   if(!evidence||!this.current(ctx,scope)||this.strict.state!=='ONLINE_ALLOWED')return null;
   return this.effectGrants.approve(ctx,scope,candidate,{...evidence,humanConfirmed:true});
  }catch{return null;}
 }
 async approveLive(ctx:OperationContext,binding:GrantBinding,input:unknown,confirmed:boolean):Promise<LiveRequest|null>{
  if(confirmed!==true||!this.deps.live||!this.current(ctx,binding)||this.strict.state!=='ONLINE_ALLOWED')return null;
  try{
   const snapshot=structuredClone(input),scope=snapshotBinding(binding);
   const evidence=await this.deps.live.verify(snapshot,scope);
   if(!evidence||!this.current(ctx,scope)||this.strict.state!=='ONLINE_ALLOWED')return null;
   return this.liveGrants.approve(ctx,scope,snapshot,{...evidence,humanConfirmed:true});
  }catch{return null;}
 }
 finish(ctx:OperationContext):void{
  const entry=this.#active.get(ctx);
  if(!entry)return;
  this.#active.delete(ctx);entry.dispose();entry.controller.abort();
 }
 close():void{if(this.#closed)return;this.#closed=true;this.strict.close();}
}
