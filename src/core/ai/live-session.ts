import type {PrivacyRuntime} from '../policy/host-runtime';
import type {LiveRequest,LiveSpec} from '../policy/live-consent';
import type {AuthorizedEvent,TransportEvent} from '../policy/stream';
import type {OperationContext} from '../contracts/runtime';
import {describeMicrophoneError,LiveMicrophoneCapture} from './live-audio';
export type LiveState='IDLE'|'CONSENT'|'CONNECTING'|'ACTIVE'|'STOPPING'|'CLOSED'|'ERROR';
type Receiver=(signal:AbortSignal,apply:(event:TransportEvent)=>Promise<boolean>)=>Promise<void>;
/** Trusted host only. An online session, verified transport registration and fresh approval must already exist. */
export class LiveSessionController{
 #state:LiveState='IDLE';#lease:AbortController|undefined;#request:LiveRequest|undefined;#ctx:OperationContext|undefined;#sequence=0;#sending=false;
 #mic:LiveMicrophoneCapture|undefined;#micOpening=false;#lastError:string|null=null;
 constructor(
  private readonly runtime:PrivacyRuntime,
  private readonly adapterId:string,
  private readonly read:Receiver,
  private readonly update:(state:LiveState)=>void,
  private readonly output:(event:AuthorizedEvent)=>void,
  private readonly onError?:(message:string)=>void,
 ){}
 get state(){return this.#state;}
 get errorMessage(){return this.#lastError;}
 private set(state:LiveState){this.#state=state;this.update(state);}
 private fail(message:string){this.#lastError=message;this.onError?.(message);}
 private preconditionError(spec:LiveSpec,confirmed:boolean):string|null{
  if(!confirmed)return 'Explicit Live consent is required before starting.';
  if(this.runtime.strict.state!=='ONLINE_ALLOWED')return 'An active online session is required before starting Gemini Live.';
  if(!isSecureContext)return 'Gemini Live requires a secure HTTPS or localhost context.';
  if(!navigator.userActivation?.isActive)return 'Start Gemini Live from a direct button click or user action.';
  if(document.visibilityState!=='visible')return 'Gemini Live can only start while this tab is visible.';
  if(!navigator.locks)return 'Browser lock support is required for Gemini Live.';
  if(!Number.isSafeInteger(spec.durationMs)||spec.durationMs<1||spec.durationMs>300000||spec.tools.length)return 'Invalid Gemini Live session specification.';
  return null;
 }
 async start(spec:LiveSpec,confirmed:boolean,signal:AbortSignal){
  const err=this.preconditionError(spec,confirmed);
  if(err){this.fail(err);throw new Error('POLICY_DENIED');}
  if(this.#lease||signal.aborted){this.fail('Live session could not start.');throw new Error('POLICY_DENIED');}
  this.#lastError=null;
  const lease=new AbortController();this.#lease=lease;this.#sequence=0;this.set('CONSENT');
  const timeout=AbortSignal.timeout(Math.min(spec.durationMs,300000));
  const combined=AbortSignal.any([lease.signal,signal,timeout]);
  const stop=()=>this.stop();const hidden=()=>{if(document.visibilityState!=='visible')stop();};
  combined.addEventListener('abort',stop,{once:true});window.addEventListener('offline',stop);window.addEventListener('pagehide',stop);document.addEventListener('visibilitychange',hidden);
  try{
   await navigator.locks.request('vaultlens:live-session',{mode:'exclusive',ifAvailable:true},async lock=>{
    if(!lock||combined.aborted){this.fail('Another Live session is already active.');throw new Error('POLICY_DENIED');}
    const ctx=await this.runtime.operation('infer',Math.min(spec.durationMs,300000),combined);this.#ctx=ctx;
    const binding=this.runtime.binding(ctx,[]),request=await this.runtime.approveLive(ctx,binding,spec,true);
    if(!request||combined.aborted){this.fail('Live session approval was denied or expired.');throw new Error('POLICY_DENIED');}
    this.#request=request;this.set('CONNECTING');
    if(!await this.runtime.broker.openLive(request,this.adapterId)||combined.aborted){this.fail('Unable to connect to the Gemini Live service.');throw new Error('MODEL_UNAVAILABLE');}
    this.set('ACTIVE');
    await this.read(combined,event=>this.runtime.broker.receiveLive(request,event,value=>{
     if(!combined.aborted&&this.#request===request)this.output(value);
    }));
   });
   if(!combined.aborted)this.set('CLOSED');
  }catch(error){
   if(!combined.aborted){
    if(!this.#lastError){
     this.fail(error instanceof Error&&error.message==='MODEL_UNAVAILABLE'?'Gemini Live connection failed or ended unexpectedly.':'Gemini Live session failed.');
    }
    this.set('ERROR');
   }
  }
  finally{
   combined.removeEventListener('abort',stop);window.removeEventListener('offline',stop);window.removeEventListener('pagehide',stop);document.removeEventListener('visibilitychange',hidden);
   this.dispose();if(this.#state==='STOPPING'||combined.aborted)this.set('CLOSED');this.#lease=undefined;
  }
 }
 async enableMicrophone(confirmed:boolean):Promise<boolean>{
  const request=this.#request;
  if(!request||this.#state!=='ACTIVE'||this.runtime.strict.state!=='ONLINE_ALLOWED'){
   this.fail('Start an active online Live session before enabling the microphone.');
   return false;
  }
  if(!confirmed){
   this.fail('Explicit microphone permission is required.');
   return false;
  }
  if(this.#mic||this.#micOpening)return true;
  this.#micOpening=true;
  try{
   if(!await this.runtime.broker.liveMicrophone(request,true,true)){
    this.fail('Microphone capture was denied by the current Live session policy.');
    return false;
   }
   const capture=await LiveMicrophoneCapture.start({
    ...(this.#lease?{signal:this.#lease.signal}:{}),
    onFrame:async bytes=>{
     if(this.#request!==request||this.#state!=='ACTIVE'||!this.runtime.broker.liveCapturing(request))return;
     const ok=await this.runtime.broker.sendLiveAudio(request,this.#sequence++,bytes);
     if(!ok)this.stop();
    },
    onError:message=>{
     this.fail(message);
     this.mute();
    },
   });
   if(this.#request!==request||this.#state!=='ACTIVE'||this.#lease?.signal.aborted){
    await capture.stop();
    return false;
   }
   this.#mic=capture;
   return true;
  }catch(error){
   void this.runtime.broker.liveMicrophone(request,false,true);
   this.fail(describeMicrophoneError(error));
   return false;
  }finally{
   this.#micOpening=false;
  }
 }
 async allowFixture(confirmed:boolean){
  const request=this.#request;if(!request||this.#state!=='ACTIVE'||!confirmed)return false;
  return this.runtime.broker.liveMicrophone(request,true,true);
 }
 mute(){
  const mic=this.#mic;this.#mic=undefined;
  if(mic)void mic.stop().catch(()=>{});
  const request=this.#request;if(request)void this.runtime.broker.liveMicrophone(request,false,true);
 }
 async sendFixtureFrame(bytes:Uint8Array){
  const request=this.#request;
  if(!request||this.#state!=='ACTIVE'||this.#sending||!this.runtime.broker.liveCapturing(request)||bytes.byteLength>16000||bytes.byteLength<2||bytes.byteLength%2)return false;
  this.#sending=true;
  try{const ok=await this.runtime.broker.sendLiveAudio(request,this.#sequence++,bytes);if(!ok)this.stop();return ok;}finally{this.#sending=false;}
 }
 private dispose(){
  const mic=this.#mic;this.#mic=undefined;
  if(mic)void mic.stop().catch(()=>{});
  const request=this.#request;this.#request=undefined;if(request)this.runtime.broker.closeLive(request.token);
  const ctx=this.#ctx;this.#ctx=undefined;if(ctx)this.runtime.finish(ctx);
 }
 stop(){if(!this.#lease||this.#state==='STOPPING')return;this.set('STOPPING');this.dispose();if(!this.#lease.signal.aborted)this.#lease.abort();}
}
