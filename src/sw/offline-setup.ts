import type {KnowledgeDb} from '../core/storage/db';
import {PrivacyRuntime} from '../core/policy/host-runtime';
import {SyncSessionHost} from '../core/sync/session-host';
import type {SyncRelease} from '../core/sync/session-host';
import {FirebaseOnlineController} from '../firebase/online-controller';
import type {VerifiedOnlineTarget} from '../firebase/online-controller';
import {OnlineSession} from '../firebase/online-session';
import {strictShellBarrier} from './context-barrier';
import {freezePayload} from '../core/policy/payload';
import type {TransportAdapter} from '../core/policy/egress';
import {staticAdapter,staticPayload,STATIC_ADAPTER,STATIC_MAX_BYTES,fetchManifest,fetchAsset} from './static-transport';
import {prepareOfflineShell} from './register';
import {workerManifest,workerAsset} from './worker-transport';
import {schemaCompatible} from '../core/storage/migration-gate';
import {KNOWLEDGE_SCHEMA_VERSION} from '../core/storage/migrations';
import {cacheReady} from './cache-stage';
import {dispatchControl} from '../firebase/control-adapter';
import {QuotaCircuit} from '../core/ai/retry';
import {CloudWorkspace} from '../core/ai/cloud-workspace';
import {effectiveConfig} from '../core/policy/config-snapshot';
import {configKilled} from '../core/policy/config-kill';
import type {ExecutionTrace} from '../core/ai/execution-trace';
import {loadConfigSnapshot} from '../core/policy/config-controller';
import type {DeviceHost} from '../core/ai/device-host';
import type {ComposerMode} from '../core/ai/route-policy';
import type {GroundingSelection} from '../core/ai/public-web-tools';
import {webFeatureVerified,exactPublicUrls,publicUrl} from '../core/ai/public-web-tools';
import type {InferenceRelease} from '../core/ai/workspace-inference';
import type {PrivacyRuntime as InferenceRuntime} from '../core/policy/host-runtime';
import type {OfflineManifest} from './cache-manifest';
import type {LiveAdapter,LiveApproval,LiveSpec} from '../core/policy/live-consent';
import type {GrantBinding} from '../core/policy/consent';
import type {LiveState} from '../core/ai/live-session';
import {LiveSessionController} from '../core/ai/live-session';
import type {OfflineDownloadProgress} from '../core/policy/server-models-and-privacy';

/** Verified evidence is supplied by the release host, never inferred from configuration. */
export interface WorkspaceRelease extends SyncRelease {
 target:VerifiedOnlineTarget;
 inference?:InferenceRelease;
 localSpeech?:import('../core/tools/local-speech').LocalSpeechAuthority;
 localLanguage?:import('../core/tools/local-language').LocalLanguageAuthority;
 attachments?:import('../core/knowledge/attachment-workspace').AttachmentRelease;
 ftsCapability?:()=>import('../core/contracts/capabilities').Capability|undefined;
 /** Host evidence for local editor assets and the deployed style policy. */
 markdownEditor?:{current():boolean;styleNonce():string|null};
 transportCurrent():boolean;
 teardownCurrent():boolean;
}
const LIVE_ADAPTER_ID='group07:live';
export type LiveUiSnapshot=Readonly<{state:LiveState;micActive:boolean;model:string|null;statusDetail:string;spec:LiveSpec|null}>;

export class WorkspaceOnlineRuntime{
 #adapters=new Map<string,TransportAdapter>();
 #liveAdapters=new Map<string,LiveAdapter>();
 #liveListeners=new Set<()=>void>();
 #liveSession:LiveSessionController|undefined;
 #liveLease:AbortController|undefined;
 #liveTask:Promise<void>|undefined;
 #liveCloseAdapter:(()=>Promise<void>)|undefined;
 #liveState:LiveState='IDLE';
 #liveMic=false;
 #liveApproved=false;
 #liveDetail='';
 #liveSnapshot:LiveUiSnapshot|undefined;
 #runtime:PrivacyRuntime;
 #session:OnlineSession;
 readonly sync:SyncSessionHost;
 #controllerReady=false;
 #controller:FirebaseOnlineController|undefined;
 #cloud:CloudWorkspace|undefined;
 #quota=new QuotaCircuit();
 #inferenceLease:AbortController|undefined;
 #modelSetup=false;
 #inferenceClosing:Promise<void>|undefined;
 #connecting=false;
 #backupSession:AbortController|null=null;
 #backupClosing:Promise<void>|null=null;
 #running=false;
 #closed=false;
 constructor(private readonly db:KnowledgeDb,profileId:string,private readonly release?:WorkspaceRelease){
  const verified=()=>release?.transportCurrent()===true&&release.target.current();
  const lifecycle=new OnlineSession({permits:()=>verified()},strictShellBarrier(db,()=>release?.teardownCurrent()===true));
  this.#session=lifecycle;
  this.sync=new SyncSessionHost(db,profileId,release??{current:()=>false,authDestination:'',firestoreDestination:''});
  this.#runtime=new PrivacyRuntime(db,{profileId,accountGeneration:0,unlockGeneration:0,
   configVersion:1,capabilityVersion:1,chatId:null,chatLocalOnly:true},{
   lifecycle,adapters:this.#adapters,transportVerified:verified,
   verifyPublic:async(payload,binding)=>this.#cloud?.verify(payload,binding)??null,
   onInvalidate:()=>{this.#cloud?.close();this.#adapters.clear();this.#liveApproved=false;this.#liveSession?.stop();this.#liveAdapters.clear();const syncHost=this.sync as unknown as {invalidateTransient?:()=>void;invalidate:()=>void};if(typeof syncHost.invalidateTransient==='function')syncHost.invalidateTransient();},
   effects:{adapters:this.sync.adapters,authority:this.sync.authority,verify:(effect,binding)=>this.sync.verify(effect,binding)},
   live:{adapters:this.#liveAdapters,verify:(input,binding)=>this.verifyLive(input,binding)},
  });
  this.sync.attach(this.#runtime);
  if(release?.inference?.cloud?.current()===true){
   void import('../firebase/remote-config').then(m=>m.fetchPublicServerModels(release.target.config)).catch(()=>{});
   void (this.sync as unknown as {rehydrateFromFirebase?:()=>Promise<unknown>}).rehydrateFromFirebase?.().catch(()=>{});
  }
 }
 get busy(){return this.#running||this.#connecting||!!this.#inferenceLease||!!this.#inferenceClosing||!!this.#backupSession||!!this.#backupClosing||!!this.#liveLease||!!this.#liveTask||this.#liveState==='CONSENT';}
 get modelSetupAvailable(){return this.release?.inference?.device.onlinePreparation?.current()===true;}
 async openModelSetup(signal:AbortSignal){
  if(!this.modelSetupAvailable||!this.release||this.#closed||this.busy||this.onlineAllowed||signal.aborted)throw new Error('POLICY_DENIED');
  const lease=new AbortController();this.#inferenceLease=lease;this.#modelSetup=true;
  const combined=AbortSignal.any([lease.signal,signal,AbortSignal.timeout(120000)]);
  try{
   await this.#runtime.selectInferenceChat(null,true,1,combined);
   await this.#runtime.boot(combined);
   if(combined.aborted||await this.#runtime.allowOnline(true,combined)!=='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
   if(combined.aborted||this.#inferenceLease!==lease)throw new Error('CANCELLED');
   combined.addEventListener('abort',()=>{if(this.#inferenceLease===lease)void this.endInference().catch(()=>{});},{once:true});
  }catch(error){await this.endInference().catch(()=>{});throw error;}
 }
 async downloadDevice(device:DeviceHost,signal:AbortSignal,progress:(n:number)=>void){
  const lease=this.#inferenceLease,setup=this.release?.inference?.device.onlinePreparation;
  if(!lease||!this.#modelSetup||!setup?.current()||!this.release||!this.onlineAllowed||signal.aborted)throw new Error('POLICY_DENIED');
  const ctx=await this.#runtime.operation('probe',120000,AbortSignal.any([lease.signal,signal]));
  try{
   const binding=this.#runtime.binding(ctx,[]);
   await dispatchControl(this.#runtime,this.#adapters,{id:'firebase:model-setup',destination:setup.destination,project:this.release.target.project.projectId,purpose:'model-setup'},ctx,binding,true,async ticket=>{
    if(!setup.current()||ticket.aborted)throw new Error('POLICY_DENIED');
    await device.prepare(ticket,progress,true);return true;
   });
  }finally{this.#runtime.finish(ctx);await this.endInference().catch(()=>{});}
 }
 get cloudAggregateAvailable(){return this.cloudAvailable&&!!this.release?.inference?.cloud?.aggregate&&this.release?.attachments?.current('analytics')===true;}
 get cloudMediaAvailable(){return this.cloudAvailable&&!!this.release?.inference?.cloud?.media;}
 get cloudAvailable(){return this.release?.inference?.cloud?.current()===true&&this.release?.inference?.cloud?.providerTerms()===true;}
 get configRefreshAvailable(){return this.cloudAvailable;}
 async refreshRoutingConfig(signal:AbortSignal){
  const target=this.release?.target;
  if(!target||!this.configRefreshAvailable||this.#closed||this.busy||
   signal.aborted)throw new Error('POLICY_DENIED');
  const lease=new AbortController();this.#inferenceLease=lease;
  const combined=AbortSignal.any([lease.signal,signal,AbortSignal.timeout(30000)]);
  try{
   if(this.onlineAllowed){
    this.sync.invalidateTransient();
    if(await this.#runtime.enterStrict(AbortSignal.any([combined,AbortSignal.timeout(12000)]))==='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
   }
   await this.#runtime.selectInferenceChat(null,true,1,combined);
   await this.#runtime.boot(combined);
   if(combined.aborted||await this.#runtime.allowOnline(true,combined)!=='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
   if(!this.#controllerReady){
    const prepared=await FirebaseOnlineController.prepare(target);
    if(combined.aborted)throw new Error('CANCELLED');
    this.#controller=new FirebaseOnlineController(this.db,this.#runtime,this.#session,this.#adapters,target,prepared);
    this.sync.attachController(this.#controller);this.#controllerReady=true;
   }
   const controller=this.#controller;if(!controller)throw new Error('POLICY_DENIED');
   await controller.start(true,combined);
   if(combined.aborted||this.#inferenceLease!==lease)throw new Error('CANCELLED');
   return await controller.refreshConfig(true,combined);
  }finally{if(this.#inferenceLease===lease)await this.endInference().catch(()=>{});}
 }
 async prepareInference(thread:string,revision:number,question:string,mode:ComposerMode,signal:AbortSignal,device?:DeviceHost,media?:import('../core/ai/media-capability').CloudMediaSelection,aggregate?:import('../core/ai/cloud-aggregate-session').AggregateSelection,parentId?:string|null,regenerateUserId?:string,grounding?:GroundingSelection,preferredModel?:string,chatOptions?:{readonly useWorkspaceData?:boolean;readonly visualTools?:import('../core/ai/chat-tools-synthesizer').VisualToolSelection}){
  const target=this.release?.target,release=this.release?.inference?.cloud;
  if(grounding&&(!release?.web||mode!=='cloud-only'||media||aggregate||parentId!==undefined||regenerateUserId!==undefined))throw new Error('POLICY_DENIED');
  const web=grounding?{feature:grounding.feature,urls:[...grounding.urls]}:undefined;
  if(aggregate&&!this.cloudAggregateAvailable)throw new Error('POLICY_DENIED');
  if(!target||!release||!this.cloudAvailable||this.#closed||this.busy||
   signal.aborted||release.project!==target.project.projectId)throw new Error('POLICY_DENIED');
  const lease=new AbortController();this.#inferenceLease=lease;
  const combined=AbortSignal.any([lease.signal,signal,AbortSignal.timeout(120000)]);
  try{
   if(this.onlineAllowed){
    this.sync.invalidateTransient();
    if(await this.#runtime.enterStrict(AbortSignal.any([combined,AbortSignal.timeout(12000)]))==='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
   }
   const config=await loadConfigSnapshot(this.db,release.project);
   if(combined.aborted)throw new Error('CANCELLED');
   const killed=await configKilled(this.db);
   if(killed)throw new Error('MODEL_UNAVAILABLE');
   if(web){
    const trimmedPreferred=typeof preferredModel==='string'?preferredModel.trim():'';
    const selectedWebModel=trimmedPreferred.length>0&&release.models.includes(trimmedPreferred)&&!this.#quota.blocked(release.project,release.backend,trimmedPreferred)
     ?trimmedPreferred
     :(config?.config.cloud_model??release.models[0]??'');
    const evidence=release.web?.evidence(selectedWebModel);
    const routing=effectiveConfig(config,release.project,Date.now(),{
     models:release.models,cloud:true,search:webFeatureVerified(evidence,'search'),urlContext:webFeatureVerified(evidence,'url-context'),live:false,sync:false,
    },false,killed);
    if(!evidence||!(web.feature==='search'?routing.search&&web.urls.length===0:
     web.feature==='url-context'&&routing.urlContext&&web.urls.length<=8&&new Set(web.urls).size===web.urls.length&&
     exactPublicUrls(question,web.urls)&&web.urls.every(url=>publicUrl(url)&&evidence.publicUrlVerified(url))))throw new Error('POLICY_DENIED');
   }
   if(combined.aborted||this.#inferenceLease!==lease)throw new Error('CANCELLED');
   await this.#runtime.selectInferenceChat(thread,false,config?.version??1,combined);
   await this.#runtime.boot(combined);
   if(combined.aborted||await this.#runtime.allowOnline(true,combined)!=='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
   if(!this.#controllerReady){
    const prepared=await FirebaseOnlineController.prepare(target);
    if(combined.aborted)throw new Error('CANCELLED');
    this.#controller=new FirebaseOnlineController(this.db,this.#runtime,this.#session,this.#adapters,target,prepared);
    this.sync.attachController(this.#controller);this.#controllerReady=true;
   }
   const controller=this.#controller;if(!controller)throw new Error('POLICY_DENIED');
   await controller.start(true,combined);
   if(combined.aborted||this.#inferenceLease!==lease)throw new Error('CANCELLED');
   combined.addEventListener('abort',()=>{if(this.#inferenceLease===lease)void this.endInference().catch(()=>{});},{once:true});
   this.#cloud=new CloudWorkspace(this.db,this.#runtime,release,this.#adapters,controller,this.#quota);
   if(device)this.#cloud.attachDevice(device);
   return await this.#cloud.prepare(thread,revision,question,mode,combined,media,aggregate,parentId,regenerateUserId,web,preferredModel,chatOptions);
  }catch(error){if(this.#inferenceLease===lease)await this.endInference().catch(()=>{});throw error;}
 }
 editPublicQuestion(question:string){if(!this.#cloud)throw new Error('POLICY_DENIED');return this.#cloud.editPublic(question);}
 reviewPublicQuestion(){if(!this.#cloud)throw new Error('POLICY_DENIED');return this.#cloud.reviewPublic();}
 preparePreferredInference(){if(!this.#cloud)throw new Error('POLICY_DENIED');return this.#cloud.preparePreferred();}
 approveInference(id:string){if(!this.#cloud)throw new Error('POLICY_DENIED');return this.#cloud.approve(id);}
 async aggregateProposal(id:string){if(!this.#cloud)throw new Error('POLICY_DENIED');try{return await this.#cloud.aggregateProposal(id);}catch(error){await this.endInference().catch(()=>{});throw error;}}
 async aggregateSend(id:string){if(!this.#cloud)throw new Error('POLICY_DENIED');try{return await this.#cloud.aggregateSend(id);}finally{await this.endInference().catch(()=>{});}}
 async sendInference(id:string,onChunk?:(value:string)=>void,onTrace?:(value:ExecutionTrace)=>void){
  if(!this.#cloud)throw new Error('POLICY_DENIED');
  try{return await this.#cloud.send(id,onChunk,onTrace);}finally{await this.endInference().catch(()=>{});}
 }
 async sendGrounding(id:string){
  const cloud=this.#cloud;if(!cloud)throw new Error('POLICY_DENIED');
  try{return await cloud.sendGrounding(id);}
  catch(error){if(this.#cloud===cloud)await this.endInference().catch(()=>{});throw error;}
 }
 async readGrounding(){return this.#cloud?.readGrounding()??null;}
 async endInference(){
  if(this.#inferenceClosing)return this.#inferenceClosing;
  const lease=this.#inferenceLease;if(!lease)return;
  this.#inferenceLease=undefined;this.#modelSetup=false;lease.abort();this.#cloud?.close();this.#cloud=undefined;
  const close=this.#runtime.enterStrict(AbortSignal.timeout(12000)).then(state=>{
   if(state==='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
  }).finally(()=>{this.#inferenceClosing=undefined;});
  this.#inferenceClosing=close;return close;
 }
 /** Trusted local host only; never exposed to React. */
 inferenceRuntime():InferenceRuntime{return this.#runtime;}
 get backupActive(){return !!this.#backupSession&&!this.#backupSession.signal.aborted&&this.onlineAllowed;}
 async routingStatus(){
  const release=this.release?.inference?.cloud,project=release?.project??this.release?.target.project.projectId??'',now=Date.now();
  const snapshot=project?await loadConfigSnapshot(this.db,project,now):null;
  const activeModel=snapshot?.config.cloud_model??release?.models[0]??'';
  const webEvidence=activeModel?release?.web?.evidence(activeModel):undefined;
  return effectiveConfig(snapshot,project,now,{
   models:release?.models??[],
   cloud:this.cloudAvailable,
   search:webFeatureVerified(webEvidence,'search'),
   urlContext:webFeatureVerified(webEvidence,'url-context'),
   live:this.liveAvailable,
   sync:this.sync.enabled,
  },!this.onlineAllowed,await configKilled(this.db));
 }
 private buildLiveSnapshot():LiveUiSnapshot{
  const spec=this.liveSpec();
  return Object.freeze({
   state:this.#liveState,
   micActive:this.#liveMic,
   model:spec?.model??null,
   statusDetail:this.#liveDetail,
   spec,
  });
 }
 private emitLive(){
  this.#liveSnapshot=this.buildLiveSnapshot();
  for(const listener of this.#liveListeners)try{listener();}catch{/* UI cannot authorize live */}
 }
 get liveAvailable(){return this.cloudAvailable&&this.release?.inference?.cloud?.live?.current()===true;}
 liveSpec():LiveSpec|null{
  const live=this.release?.inference?.cloud?.live;
  if(!live||!this.liveAvailable)return null;
  return Object.freeze({
   destination:live.destination,
   backend:live.backend,
   project:live.project,
   model:live.model,
   durationMs:live.durationMs,
   maxBytes:live.maxBytes,
   maxFrames:live.maxFrames,
   tools:Object.freeze([]),
   microphone:true,
   camera:false,
   automaticResume:false,
  });
 }
 liveSubscribe=(listener:()=>void)=>{this.#liveListeners.add(listener);return ()=>{this.#liveListeners.delete(listener);};};
 liveSnapshot():LiveUiSnapshot{
  if(!this.#liveSnapshot)this.#liveSnapshot=this.buildLiveSnapshot();
  return this.#liveSnapshot;
 }
 private async verifyLive(input:unknown,binding:GrantBinding):Promise<Omit<LiveApproval,'humanConfirmed'>|null>{
  const spec=this.liveSpec();
  if(!spec||!this.#liveApproved||!this.#liveSession||!this.#liveAdapters.has(LIVE_ADAPTER_ID)||this.strictState!=='ONLINE_ALLOWED'||binding.sources.length)return null;
  const candidate=input as Partial<LiveSpec>;
  if(candidate.destination!==spec.destination||candidate.backend!==spec.backend||candidate.project!==spec.project||candidate.model!==spec.model||
   candidate.durationMs!==spec.durationMs||candidate.maxBytes!==spec.maxBytes||candidate.maxFrames!==spec.maxFrames||
   candidate.camera!==false||candidate.automaticResume!==false||!Array.isArray(candidate.tools)||candidate.tools.length>0)return null;
  return {independentPublic:true,nonPersonal:true,nonConfidential:true,providerVerified:true,adapterVerified:true};
 }
 requestLiveConsent():void{
  if(!this.liveAvailable||this.#closed||this.busy||this.onlineAllowed)throw new Error('POLICY_DENIED');
  this.#liveState='CONSENT';
  this.#liveMic=false;
  this.#liveDetail='Review public audio scope before connecting to Gemini Live.';
  this.emitLive();
 }
 cancelLiveConsent():void{
  if(this.#liveState!=='CONSENT')return;
  this.#liveState='IDLE';
  this.#liveMic=false;
  this.#liveDetail='';
  this.emitLive();
 }
 async confirmLiveSession(confirmed:boolean,signal:AbortSignal):Promise<void>{
  const target=this.release?.target,spec=this.liveSpec();
  if(!confirmed||!target||!spec||!this.liveAvailable||this.#closed||this.#liveState!=='CONSENT'||this.#liveLease||this.#liveTask||this.onlineAllowed||signal.aborted)throw new Error('POLICY_DENIED');
  const lease=new AbortController();this.#liveLease=lease;
  const combined=AbortSignal.any([lease.signal,signal,AbortSignal.timeout(spec.durationMs+15000)]);
  this.#liveDetail='Connecting to Gemini Live…';
  this.emitLive();
  let startedResolve!:()=>void,startedReject!:(error:unknown)=>void;
  const settledStart=new Promise<void>((resolve,reject)=>{startedResolve=resolve;startedReject=reject;});
  let startedSettled=false;
  const finishStart=(error?:unknown)=>{if(startedSettled)return;startedSettled=true;if(error!==undefined)startedReject(error);else startedResolve();};
  const task=(async()=>{
   try{
    await this.#runtime.selectInferenceChat(null,false,1,combined);
    await this.#runtime.boot(combined);
    if(combined.aborted||await this.#runtime.allowOnline(true,combined)!=='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
    if(!this.#controllerReady){
     const prepared=await FirebaseOnlineController.prepare(target);
     if(combined.aborted)throw new Error('CANCELLED');
     this.#controller=new FirebaseOnlineController(this.db,this.#runtime,this.#session,this.#adapters,target,prepared);
     this.sync.attachController(this.#controller);this.#controllerReady=true;
    }
    const controller=this.#controller;if(!controller)throw new Error('POLICY_DENIED');
    await controller.start(true,combined);
    if(combined.aborted||this.#liveLease!==lease)throw new Error('CANCELLED');
    const {onlineLiveAdapter}=await import('../core/ai/adapters/live');
    if(combined.aborted||this.#liveLease!==lease)throw new Error('CANCELLED');
    const live=onlineLiveAdapter(controller,{
     destination:spec.destination,backend:spec.backend,project:spec.project,model:spec.model,
     maxBytes:spec.maxBytes,maxFrames:spec.maxFrames,verified:()=>this.liveAvailable&&this.onlineAllowed&&!combined.aborted,
    });
    this.#liveCloseAdapter=live.close;
    this.#liveAdapters.set(LIVE_ADAPTER_ID,live.adapter);
    this.#liveApproved=true;
    const liveCtrl=new LiveSessionController(
     this.#runtime,
     LIVE_ADAPTER_ID,
     live.read,
     nextState=>{
      this.#liveState=nextState;
      if(nextState==='ACTIVE'){
       this.#liveDetail='Live session active. Microphone starts muted.';
       finishStart();
      }else if(nextState==='CLOSED'||nextState==='ERROR'){
       this.#liveMic=false;
       if(nextState==='CLOSED'&&!this.#liveDetail)this.#liveDetail='Live session closed.';
      }
      this.emitLive();
     },
     event=>{
      if(event.kind==='chunk'&&event.data&&typeof event.data==='object'){
       const payload=event.data as {outputTranscript?:string;text?:string};
       const spoken=payload.outputTranscript??payload.text;
       if(typeof spoken==='string'&&spoken.trim())this.#liveDetail=spoken.trim().slice(0,240);
       this.emitLive();
      }
     },
     message=>{
      this.#liveDetail=message;
      this.emitLive();
     },
    );
    this.#liveSession=liveCtrl;
    await liveCtrl.start(spec,true,combined);
    finishStart();
   }catch(error){
    this.#liveState='ERROR';
    this.#liveMic=false;
    if(!this.#liveDetail)this.#liveDetail='Unable to start Gemini Live session.';
    this.emitLive();
    finishStart(error);
   }finally{
    this.#liveApproved=false;
    this.#liveMic=false;
    this.#liveSession=undefined;
    this.#liveAdapters.delete(LIVE_ADAPTER_ID);
    const closeAdapter=this.#liveCloseAdapter;this.#liveCloseAdapter=undefined;
    if(closeAdapter)await closeAdapter().catch(()=>{});
    if(this.#liveLease===lease)this.#liveLease=undefined;
    await this.#runtime.enterStrict(AbortSignal.timeout(12000)).catch(()=>{});
    if(this.#liveState!=='ERROR')this.#liveState='IDLE';
    this.#liveTask=undefined;
    this.emitLive();
   }
  })();
  this.#liveTask=task;
  return settledStart;
 }
 async toggleLiveMic(enabled:boolean):Promise<boolean>{
  const session=this.#liveSession;
  if(!session||this.#liveState!=='ACTIVE')return false;
  if(!enabled){
   session.mute();
   this.#liveMic=false;
   this.#liveDetail='Microphone muted.';
   this.emitLive();
   return false;
  }
  const ok=await session.enableMicrophone(true);
  this.#liveMic=ok;
  if(ok)this.#liveDetail='Microphone live.';
  this.emitLive();
  return ok;
 }
 async stopLiveSession():Promise<void>{
  if(this.#liveState==='CONSENT'){this.cancelLiveConsent();return;}
  this.#liveApproved=false;
  this.#liveMic=false;
  this.#liveSession?.stop();
  this.#liveLease?.abort();
  await this.#liveTask?.catch(()=>{});
 }
 get strictState(){return this.#runtime.strict.state;}
 get onlineAllowed(){return this.strictState==='ONLINE_ALLOWED';}
 async enforceDeviceOnly(signal:AbortSignal){
  await this.endOnline(signal);
  return this.#runtime.enterStrict(signal);
 }
 async connectSync(confirmed:boolean,signal:AbortSignal){
  if(!confirmed||!this.release?.current()||this.#running||this.#closed||this.#connecting||this.#backupSession||this.#backupClosing||this.#inferenceLease||this.#inferenceClosing)throw new Error('POLICY_DENIED');
  this.#connecting=true;
  try{
   if(!this.#controllerReady){
    const target=this.release.target,prepared=await FirebaseOnlineController.prepare(target);
    if(signal.aborted||this.#closed)throw new Error('CANCELLED');
    this.#controller=new FirebaseOnlineController(this.db,this.#runtime,this.#session,this.#adapters,target,prepared);
    this.sync.attachController(this.#controller);this.#controllerReady=true;
   }
   return await this.sync.connect(true,signal);
  }finally{this.#connecting=false;}
 }
 async beginBackupSession(confirmed:boolean,signal:AbortSignal){
  if(!confirmed||!this.release?.backupCurrent?.()||this.#running||this.#closed||this.#connecting||
   this.#inferenceLease||this.#inferenceClosing||this.sync.selection||this.onlineAllowed||this.#backupSession||this.#backupClosing||signal.aborted)throw new Error('POLICY_DENIED');
  const lease=new AbortController();this.#backupSession=lease;
  const combined=AbortSignal.any([signal,lease.signal,AbortSignal.timeout(120000)]);
  try{
   await this.#runtime.boot(combined);
   if(combined.aborted||await this.#runtime.allowOnline(true,combined)!=='ONLINE_ALLOWED'||combined.aborted||this.#backupSession!==lease)
    throw new Error('POLICY_DENIED');
  }catch(error){await this.endBackupSession();throw error;}
 }
 async endBackupSession(){
  if(this.#backupClosing)return this.#backupClosing;
  const lease=this.#backupSession;if(!lease)return;
  lease.abort();this.#backupSession=null;
  const closing=this.#runtime.enterStrict(AbortSignal.timeout(12000)).then(state=>{
   if(state==='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
  }).finally(()=>{this.#backupClosing=null;});
  this.#backupClosing=closing;return closing;
 }
 async endOnline(signal:AbortSignal){if(this.#liveLease||this.#liveTask||this.#liveState==='CONSENT')return this.stopLiveSession();if(this.#inferenceLease||this.#inferenceClosing)return this.endInference();if(this.#backupSession||this.#backupClosing)return this.endBackupSession();await this.sync.disconnect(signal);}
 async prepare(explicit:boolean,signal:AbortSignal,onProgress?:(progress:OfflineDownloadProgress)=>void):Promise<void>{
  if(!explicit||this.#closed||this.#running||this.#connecting||this.#backupSession||this.#backupClosing||this.#inferenceLease||this.#inferenceClosing||this.#liveLease||this.#liveTask||this.#liveState==='CONSENT'||signal.aborted||!isSecureContext||!navigator.serviceWorker)throw new Error('POLICY_DENIED');
  this.#running=true;
  const timeout=AbortSignal.timeout(120000),combined=AbortSignal.any([signal,timeout]);
  try{
   if(this.onlineAllowed){
    await this.sync.disconnect(combined);
    if(await this.#runtime.enterStrict(combined)==='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
   }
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
    let actionError:unknown;
    const adapterId=`${STATIC_ADAPTER}:${crypto.randomUUID()}`;
    const adapter=staticAdapter(path,async ticket=>{
     try{result=await action(ticket);}
     catch(err){actionError=err;throw err;}
    });
    this.#adapters.set(adapterId,adapter);
    const candidate=freezePayload(staticPayload(adapter.destination),STATIC_MAX_BYTES);
    const token=this.#runtime.grants.approveControl(ctx,candidate,binding,true);
    try{
     const outcome=await this.#runtime.broker.dispatch({context:ctx,binding,candidate,token},adapterId,()=>{});
     if(outcome.status!=='applied'||!current()||result===undefined){
      if(actionError instanceof Error&&['INVALID_ASSET','INCOMPATIBLE_SCHEMA','CANCELLED','POLICY_DENIED','SETUP_REQUIRES_UNCONTROLLED_SHELL'].includes(actionError.message))throw actionError;
      throw new Error(outcome.status==='cancelled'?'CANCELLED':'SETUP_FAILED');
     }
     return result;
    }finally{this.#adapters.delete(adapterId);this.#runtime.grants.revoke(token);}
   };
   try{
    const manifest=await run<OfflineManifest>('/offline-manifest.json',ticket=>controlled?workerManifest(grant,ticket):fetchManifest(ticket));
    if(!schemaCompatible(KNOWLEDGE_SCHEMA_VERSION,manifest.schema))throw new Error('INCOMPATIBLE_SCHEMA');
    await prepareOfflineShell(manifest,ctx.signal,current,(asset)=>run(asset.path,ticket=>controlled?workerAsset(asset,grant,ticket):fetchAsset(asset,ticket)),onProgress);
    if(!await cacheReady(manifest,location.origin)||!current())throw new Error('CACHE_INCOMPLETE');
    const registration=await navigator.serviceWorker.getRegistration();
    const expectedScript=new URL('/service-worker.js',location.origin).href;
    const sameRegistration=!!registration&&registration.scope===location.origin+'/'&&
     [registration.active,registration.waiting,registration.installing].some(w=>w?.scriptURL===expectedScript);
    await run('/service-worker.js',ticket=>{
     if(ticket.aborted||!current())throw new Error('CANCELLED');
     if(sameRegistration)return registration.update();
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
 close():void{this.#closed=true;this.#inferenceLease?.abort();this.#cloud?.close();this.#cloud=undefined;this.#backupSession?.abort();this.#backupSession=null;this.#liveApproved=false;this.#liveSession?.stop();this.#liveLease?.abort();this.#liveAdapters.clear();this.#adapters.clear();if(!this.#running)this.#runtime.close();}
}
