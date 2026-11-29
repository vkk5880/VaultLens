import type {FirebaseApp} from 'firebase/app';
import type {AppCheck} from 'firebase/app-check';
import type {KnowledgeDb} from '../core/storage/db';
import type {PrivacyRuntime} from '../core/policy/host-runtime';
import type {OperationContext} from '../core/contracts/runtime';
import type {TransportAdapter} from '../core/policy/egress';
import type {OnlineSession,SessionIdentity} from './online-session';
import type {ServiceRegistry} from './service-registry';
import type {ProjectPolicy} from './project-policy';
import type {PublicFirebaseConfig} from './config';
import {prepareAppCheck} from './app-check';
import {prepareSessionServices} from './session-services';
import {prepareRemoteConfig} from './remote-config';
import {dispatchControl} from './control-adapter';
import type {ControlTarget} from './control-adapter';
import {commitConfigSnapshot} from '../core/policy/config-controller';
import type {ConfigSnapshot} from '../core/policy/config-snapshot';

export interface VerifiedOnlineTarget{
 readonly project:ProjectPolicy;
 readonly config:PublicFirebaseConfig;
 readonly setupDestination:string;
 readonly configDestination:string;
 readonly verifiedModels:readonly string[];
 current():boolean;
}
type Prepared=Readonly<{
 services:Awaited<ReturnType<typeof prepareSessionServices>>;
 check:Awaited<ReturnType<typeof prepareAppCheck>>;
 remote:Awaited<ReturnType<typeof prepareRemoteConfig>>;
 token:typeof import('firebase/app-check')['getToken'];
}>;
/** Host composition only. No service is created in the local workspace by this module.
 * The owner must prove the online document/transport and release gates first.
 */
export class FirebaseOnlineController{
 #lifetime:AbortController|undefined;
 #ready=false;
 #handles:{app:FirebaseApp;check:AppCheck|null;registry:ServiceRegistry}|undefined;
 #remote:ReturnType<Prepared['remote']>|undefined;
 constructor(private readonly db:KnowledgeDb,private readonly runtime:PrivacyRuntime,
  private readonly session:OnlineSession,private readonly adapters:Map<string,TransportAdapter>,
  private readonly target:VerifiedOnlineTarget,private readonly prepared:Prepared){}
 static async prepare(target:VerifiedOnlineTarget):Promise<Prepared>{
  if(!target.current())throw new Error('POLICY_DENIED');
  const [services,check,remote,sdk]=await Promise.all([prepareSessionServices(),prepareAppCheck(),prepareRemoteConfig(),import('firebase/app-check')]);
  if(!target.current())throw new Error('POLICY_DENIED');
  return {services,check,remote,token:sdk.getToken};
 }
 private control(purpose:ControlTarget['purpose']):ControlTarget{
  return {id:'firebase:'+purpose,project:this.target.project.projectId,purpose,
   destination:purpose==='config'?this.target.configDestination:this.target.setupDestination};
 }
 async start(explicit:boolean,signal:AbortSignal):Promise<void>{
  if(!explicit||signal.aborted||!this.target.current()||!this.session.canEnable()||this.#lifetime)throw new Error('POLICY_DENIED');
  // Reserve synchronously before the first await; no competing session can start.
  const lifetime=new AbortController();this.#lifetime=lifetime;
  const combined=AbortSignal.any([signal,lifetime.signal]);
  let ctx:OperationContext|undefined;
  try{
   const operation=await this.runtime.operation('probe',30000,combined);ctx=operation;
   const binding=this.runtime.binding(operation,[]);
   if(combined.aborted||this.#lifetime!==lifetime||!this.target.current())throw new Error('CANCELLED');
   await dispatchControl(this.runtime,this.adapters,this.control('sdk-setup'),operation,binding,explicit,async ticket=>{
    if(ticket.aborted||combined.aborted||this.#lifetime!==lifetime||!this.target.current())throw new Error('POLICY_DENIED');
    const fence=binding.fence;
    const identity:SessionIdentity={profileId:fence.profileId,projectId:this.target.project.projectId,epoch:fence.policyEpoch,
     generation:fence.runtimeGeneration,purpose:'firebase-online'};
    this.session.begin(identity,lifetime.signal,registry=>{
     const app=this.prepared.services.createApp(this.target.config,registry);
     const check=this.prepared.check(app,this.target.project,registry);
     this.#handles={app,check,registry};
     registry.add('controller',()=>{
      if(this.#lifetime===lifetime){this.#ready=false;this.#handles=undefined;this.#remote=undefined;this.#lifetime=undefined;}
     });
    });
    const handles=this.#handles;
    if(!handles||ticket.aborted)throw new Error('CANCELLED');
    if(handles.check!==null){
     const tokenAbort=AbortSignal.any([ticket,AbortSignal.timeout(10000)]);
     const result=await new Promise<Awaited<ReturnType<Prepared['token']>>>((resolve,reject)=>{
      const onAbort=()=>reject(new Error('ATTESTATION_DENIED'));
      tokenAbort.addEventListener('abort',onAbort,{once:true});
      this.prepared.token(handles.check!,false).then(resolve,()=>reject(new Error('ATTESTATION_DENIED')))
       .finally(()=>tokenAbort.removeEventListener('abort',onAbort));
      if(tokenAbort.aborted)onAbort();
     });
     if(!result.token||ticket.aborted||handles.registry.signal.aborted||!this.target.current())throw new Error('ATTESTATION_DENIED');
    }else if(ticket.aborted||handles.registry.signal.aborted||!this.target.current()){
     throw new Error('CANCELLED');
    }
    return true;
   });
   if(combined.aborted||this.#lifetime!==lifetime||!this.#handles||this.#handles.registry.signal.aborted||
    !this.runtime.current(operation,binding)||!this.target.current())throw new Error('CANCELLED');
   this.#ready=true;
  }catch(error){if(this.#lifetime===lifetime)this.close();throw error;}
  finally{if(ctx)this.runtime.finish(ctx);}
 }
 async refreshConfig(explicit:boolean,signal:AbortSignal):Promise<ConfigSnapshot>{
  const handles=this.#handles;
  if(!this.#ready||!handles||handles.registry.signal.aborted||signal.aborted||!explicit||!this.target.current())throw new Error('POLICY_DENIED');
  const ctx=await this.runtime.operation('probe',20000,signal);
  try{
   const binding=this.runtime.binding(ctx,[]);
   const snapshot=await dispatchControl(this.runtime,this.adapters,this.control('config'),ctx,binding,explicit,ticket=>{
    if(ticket.aborted||handles.registry.signal.aborted||!this.target.current())throw new Error('CANCELLED');
    this.#remote??=this.prepared.remote(handles.app,handles.registry,this.target.verifiedModels[0]);
    return this.#remote.begin(ticket);
   });
   if(!snapshot)throw new Error('CONFIG_UNAVAILABLE');
   const committed=await commitConfigSnapshot(this.db,snapshot,this.target.project.projectId,this.target.verifiedModels,
    ctx.signal,()=>this.runtime.current(ctx,binding)&&this.target.current(),ctx.policyEpoch);
   // A changed configuration fences old requests; use a fresh reviewed session.
   this.close();await this.runtime.enterStrict(AbortSignal.timeout(12000));
   return committed;
  }finally{this.runtime.finish(ctx);}
 }
 /** Trusted adapters may consume these only within broker-authorized invocation. */
 withApp<T>(signal:AbortSignal,action:(app:FirebaseApp,registry:ServiceRegistry)=>T):T{
  const h=this.#handles;
  if(!this.#ready||!h||h.registry.signal.aborted||signal.aborted||!this.target.current()||this.runtime.strict.state!=='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
  return action(h.app,h.registry);
 }
 close():void{this.#ready=false;this.#lifetime?.abort();this.#lifetime=undefined;this.#remote=undefined;this.#handles=undefined;this.session.disposeLocal();}
}
