import type {PrivacyRuntime} from '../policy/host-runtime';
import type {LiveRequest,LiveSpec} from '../policy/live-consent';
import type {AuthorizedEvent,TransportEvent} from '../policy/stream';
import type {OperationContext} from '../contracts/runtime';
export type LiveState='IDLE'|'CONSENT'|'CONNECTING'|'ACTIVE'|'STOPPING'|'CLOSED'|'ERROR';
type Receiver=(signal:AbortSignal,apply:(event:TransportEvent)=>Promise<boolean>)=>Promise<void>;
/** Trusted host only. An online session, verified transport registration and fresh approval must already exist. */
export class LiveSessionController{
 #state:LiveState='IDLE';#lease:AbortController|undefined;#request:LiveRequest|undefined;#ctx:OperationContext|undefined;#sequence=0;#sending=false;
 constructor(private readonly runtime:PrivacyRuntime,private readonly adapterId:string,private readonly read:Receiver,private readonly update:(state:LiveState)=>void,private readonly output:(event:AuthorizedEvent)=>void){}
 get state(){return this.#state;}
 private set(state:LiveState){this.#state=state;this.update(state);}
 async start(spec:LiveSpec,confirmed:boolean,signal:AbortSignal){
  if(!Number.isSafeInteger(spec.durationMs)||spec.durationMs<1||spec.durationMs>300000||this.#lease||!confirmed||!isSecureContext||!navigator.userActivation?.isActive||document.visibilityState!=='visible'||!navigator.locks||signal.aborted||this.runtime.strict.state!=='ONLINE_ALLOWED'||spec.tools.length)throw new Error('POLICY_DENIED');
  const lease=new AbortController();this.#lease=lease;this.#sequence=0;this.set('CONSENT');
  const timeout=AbortSignal.timeout(Math.min(spec.durationMs,300000));
  const combined=AbortSignal.any([lease.signal,signal,timeout]);
  const stop=()=>this.stop();const hidden=()=>{if(document.visibilityState!=='visible')stop();};
  combined.addEventListener('abort',stop,{once:true});window.addEventListener('offline',stop);window.addEventListener('pagehide',stop);document.addEventListener('visibilitychange',hidden);
  try{
   await navigator.locks.request('vaultlens:live-session',{mode:'exclusive',ifAvailable:true},async lock=>{
    if(!lock||combined.aborted)throw new Error('POLICY_DENIED');
    const ctx=await this.runtime.operation('infer',Math.min(spec.durationMs,300000),combined);this.#ctx=ctx;
    const binding=this.runtime.binding(ctx,[]),request=await this.runtime.approveLive(ctx,binding,spec,true);
    if(!request||combined.aborted)throw new Error('POLICY_DENIED');
    this.#request=request;this.set('CONNECTING');
    if(!await this.runtime.broker.openLive(request,this.adapterId)||combined.aborted)throw new Error('MODEL_UNAVAILABLE');
    this.set('ACTIVE');
    await this.read(combined,event=>this.runtime.broker.receiveLive(request,event,value=>{
     if(!combined.aborted&&this.#request===request)this.output(value);
    }));
   });
   if(!combined.aborted)this.set('CLOSED');
  }catch{if(!combined.aborted)this.set('ERROR');}
  finally{
   combined.removeEventListener('abort',stop);window.removeEventListener('offline',stop);window.removeEventListener('pagehide',stop);document.removeEventListener('visibilitychange',hidden);
   this.dispose();if(this.#state==='STOPPING'||combined.aborted)this.set('CLOSED');this.#lease=undefined;
  }
 }
 async allowFixture(confirmed:boolean){
  const request=this.#request;if(!request||this.#state!=='ACTIVE'||!confirmed)return false;
  return this.runtime.broker.liveMicrophone(request,true,true);
 }
 mute(){
  const request=this.#request;if(request)void this.runtime.broker.liveMicrophone(request,false,true);
 }
 async sendFixtureFrame(bytes:Uint8Array){
  const request=this.#request;
  if(!request||this.#state!=='ACTIVE'||this.#sending||!this.runtime.broker.liveCapturing(request)||bytes.byteLength>16000||bytes.byteLength<2||bytes.byteLength%2)return false;
  this.#sending=true;
  try{const ok=await this.runtime.broker.sendLiveAudio(request,this.#sequence++,bytes);if(!ok)this.stop();return ok;}finally{this.#sending=false;}
 }
 private dispose(){const request=this.#request;this.#request=undefined;if(request)this.runtime.broker.closeLive(request.token);const ctx=this.#ctx;this.#ctx=undefined;if(ctx)this.runtime.finish(ctx);}
 stop(){if(!this.#lease||this.#state==='STOPPING')return;this.set('STOPPING');this.dispose();if(!this.#lease.signal.aborted)this.#lease.abort();}
}
