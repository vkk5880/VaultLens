import type { KnowledgeDb } from '../core/storage/db';
import { PrivacyRuntime } from '../core/policy/host-runtime';
import { OnlineSession } from '../firebase/online-session';
import { strictShellBarrier } from './context-barrier';
import { freezePayload } from '../core/policy/payload';
import type { TransportAdapter } from '../core/policy/egress';
import { staticAdapter,staticPayload,STATIC_ADAPTER,STATIC_MAX_BYTES,fetchManifest,fetchAsset } from './static-transport';
import { prepareOfflineShell } from './register';
import { workerManifest,workerAsset } from './worker-transport';
import { schemaCompatible } from '../core/storage/migration-gate';
import { KNOWLEDGE_SCHEMA_VERSION } from '../core/storage/migrations';
import { cacheReady } from './cache-stage';
import type { OfflineManifest } from './cache-manifest';

export class WorkspaceOnlineRuntime{
 #adapters=new Map<string,TransportAdapter>();
 #runtime:PrivacyRuntime;
 #running=false;
 #closed=false;
 constructor(db:KnowledgeDb,profileId:string){
  const lifecycle=new OnlineSession(undefined,strictShellBarrier(db,()=>false));
  this.#runtime=new PrivacyRuntime(db,{profileId,accountGeneration:0,unlockGeneration:0,
   configVersion:1,capabilityVersion:1,chatId:null,chatLocalOnly:true},{
   lifecycle,adapters:this.#adapters,transportVerified:()=>false,
   verifyPublic:async()=>null,onInvalidate:()=>this.#adapters.clear(),
  });
 }
 async prepare(explicit:boolean,signal:AbortSignal):Promise<void>{
  if(!explicit||this.#closed||this.#running||signal.aborted||!isSecureContext||!navigator.serviceWorker)throw new Error('POLICY_DENIED');
  this.#running=true;
  const timeout=AbortSignal.timeout(120000),combined=AbortSignal.any([signal,timeout]);
  try{
   // This is the existing Group 03 broker with a narrow setup-only admission mode.
   await this.#runtime.boot(combined);
   if(!await this.#runtime.beginStaticSetup(explicit,combined))throw new Error('POLICY_DENIED');
   const ctx=await this.#runtime.operation('probe',119000,combined);
   const binding=this.#runtime.binding(ctx,[]),lease=this.#runtime.strict.staticSetupLease;
   if(!lease)throw new Error('POLICY_DENIED');
   const grant={epoch:ctx.policyEpoch,lease},controlled=!!navigator.serviceWorker.controller;
   const current=()=>this.#runtime.current(ctx,binding)&&this.#runtime.strict.staticSetupActive;
   const run=async <T>(path:string,action:(ticket:AbortSignal)=>Promise<T>):Promise<T>=>{
    if(!current())throw new Error('CANCELLED');
    let result:T|undefined;
    const adapter=staticAdapter(path,async ticket=>{result=await action(ticket);});
    this.#adapters.set(STATIC_ADAPTER,adapter);
    const candidate=freezePayload(staticPayload(adapter.destination),STATIC_MAX_BYTES);
    const token=this.#runtime.grants.approveControl(ctx,candidate,binding,true);
    try{
     const outcome=await this.#runtime.broker.dispatch({context:ctx,binding,candidate,token},STATIC_ADAPTER,()=>{});
     if(outcome.status!=='applied'||!current()||result===undefined)throw new Error('SETUP_FAILED');
     return result;
    }finally{this.#adapters.delete(STATIC_ADAPTER);this.#runtime.grants.revoke(token);}
   };
   try{
    const manifest=await run<OfflineManifest>('/offline-manifest.json',ticket=>controlled?workerManifest(grant,ticket):fetchManifest(ticket));
    if(!schemaCompatible(KNOWLEDGE_SCHEMA_VERSION,manifest.schema))throw new Error('INCOMPATIBLE_SCHEMA');
    await prepareOfflineShell(manifest,ctx.signal,current,(asset)=>run(asset.path,ticket=>controlled?workerAsset(asset,grant,ticket):fetchAsset(asset,ticket)));
    if(!await cacheReady(manifest,location.origin)||!current())throw new Error('CACHE_INCOMPLETE');
    const registration=await navigator.serviceWorker.getRegistration();
    await run('/service-worker.js',ticket=>{
     if(ticket.aborted||!current())throw new Error('CANCELLED');
     if(registration)return registration.update();
     return navigator.serviceWorker.register('/service-worker.js',{scope:'/',type:'module',updateViaCache:'none'});
    });
   }finally{this.#runtime.finish(ctx);}
  }finally{
   this.#adapters.clear();
   // Restore durable strict even after a cancelled or failed setup.
   try{await this.#runtime.enterStrict(AbortSignal.timeout(12000));}
   finally{this.#running=false;if(this.#closed)this.#runtime.close();}
  }
 }
 close():void{this.#closed=true;this.#adapters.clear();if(!this.#running)this.#runtime.close();}
}
