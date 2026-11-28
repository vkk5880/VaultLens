import {getAI,getLiveGenerativeModel,GoogleAIBackend,ResponseModality} from 'firebase/ai';
import type {LiveSession} from 'firebase/ai';
import type {FirebaseOnlineController} from '../../../firebase/online-controller';
import type {LiveAdapter,LiveSpec,LiveChannel} from '../../policy/live-consent';
import type {TransportEvent} from '../../policy/stream';
import {abortable} from '../../policy/stream';

type Options=Readonly<{destination:string;backend:string;project:string;model:string;maxBytes:number;maxFrames:number;verified():boolean}>;
/** Preview SDK; only the existing broker may invoke open/sendAudio. No raw microphone or tool access. */
export function onlineLiveAdapter(controller:FirebaseOnlineController,options:Options){
 const config=Object.freeze({...options});let session:LiveSession|undefined,closing:Promise<void>|undefined,opening=false;
 const close=()=>{const active=session;session=undefined;if(active&&!closing)closing=active.close();return closing??Promise.resolve();};
 const adapter:LiveAdapter={
  destination:config.destination,backend:config.backend,project:config.project,model:config.model,
  maxBytes:config.maxBytes,maxFrames:config.maxFrames,tools:[],
  open(spec:LiveSpec,signal:AbortSignal):Promise<LiveChannel>{
   if(opening||session||closing||signal.aborted||!config.verified()||spec.tools.length||spec.model!==config.model||spec.project!==config.project||spec.backend!==config.backend||spec.destination!==config.destination||spec.automaticResume||spec.camera)throw new Error('POLICY_DENIED');
   opening=true;
   try{return controller.withApp(signal,(app,registry)=>{
    if(app.options.projectId!==config.project)throw new Error('POLICY_DENIED');
    const lease=AbortSignal.any([signal,registry.signal,AbortSignal.timeout(15000)]);
    const model=getLiveGenerativeModel(getAI(app,{backend:new GoogleAIBackend()}),{model:config.model,generationConfig:{responseModalities:[ResponseModality.AUDIO]}});
    const state:{pending?:Promise<LiveSession>}={};
    registry.add('group07-live',async()=>{
     if(state.pending){const value=await abortable(state.pending,AbortSignal.timeout(15000));await abortable(value.close(),AbortSignal.timeout(15000));}
     await abortable(close(),AbortSignal.timeout(15000));
    });
    const pending=model.connect();
    state.pending=pending;
    void pending.then(value=>{if(lease.aborted||!config.verified())void value.close().catch(()=>{});},()=>{});
    return abortable(pending,lease).then(value=>{
     if(lease.aborted||!config.verified()){void value.close().catch(()=>{});throw new Error('CANCELLED');}
     session=value;
     const terminate=()=>{void close().catch(()=>{});};
     signal.addEventListener('abort',terminate,{once:true});registry.signal.addEventListener('abort',terminate,{once:true});
     return {sendAudio(bytes:Uint8Array,ticket:AbortSignal){
      if(session!==value||ticket.aborted||signal.aborted||registry.signal.aborted||!config.verified()||bytes.length<2||bytes.length>16000||bytes.length%2)throw new Error('POLICY_DENIED');
      let raw='';for(const byte of bytes)raw+=String.fromCharCode(byte);
      return value.sendAudioRealtime({mimeType:'audio/pcm;rate=16000',data:btoa(raw)});
     },close:terminate};
    }).finally(()=>{opening=false;});
   });}catch(error){opening=false;throw error;}
  }
 };
 async function read(signal:AbortSignal,apply:(event:TransportEvent)=>Promise<boolean>){
  const active=session;if(!active||signal.aborted)throw new Error('CANCELLED');
  const iterator=active.receive();let sequence=0;
  try{
   while(!signal.aborted&&session===active&&config.verified()){
    const next=await abortable(iterator.next(),signal);if(next.done)break;
    const message=next.value;
    if(message.type!=='serverContent')throw new Error('MODEL_UNAVAILABLE'); // no resume, tool or unknown event bypass
    if(message.interrupted&&!await apply({kind:'chunk',sequence:sequence++,data:{interrupted:true}}))break;
    for(const part of message.modelTurn?.parts??[]){
     if(!('inlineData' in part)||!part.inlineData)continue;
     const data=part.inlineData;
     if(!['audio/pcm;rate=24000','audio/pcm'].includes(data.mimeType)||data.data.length>64000)throw new Error('INVALID_INPUT');
     if(!await apply({kind:'chunk',sequence:sequence++,data:{pcm:data.data}}))throw new Error('CANCELLED');
    }
    if(message.turnComplete&&!await apply({kind:'chunk',sequence:sequence++,data:{turnComplete:true}}))break;
   }
  }finally{void iterator.return(undefined).catch(()=>{});await close();}
 }
 return {adapter,read,close};
}
