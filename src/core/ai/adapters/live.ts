import {getLiveGenerativeModel,ResponseModality} from 'firebase/ai';
import type {LiveSession} from 'firebase/ai';
import type {FirebaseOnlineController} from '../../../firebase/online-controller';
import type {ServiceRegistry} from '../../../firebase/service-registry';
import type {LiveAdapter,LiveSpec,LiveChannel} from '../../policy/live-consent';
import type {TransportEvent} from '../../policy/stream';
import {abortable} from '../../policy/stream';
import {createFirebaseAI,mapAIError} from './hybrid';

type Options=Readonly<{destination:string;backend:string;project:string;model:string;maxBytes:number;maxFrames:number;verified():boolean}>;

function encodeBase64Bytes(bytes:Uint8Array):string{
 let raw='';
 for(let i=0;i<bytes.length;i+=8192){
  raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
 }
 return btoa(raw);
}

function splitPcmBase64Chunks(base64:string):string[]{
 if(base64.length<=64000)return [base64];
 const decoded=atob(base64);
 const bytes=new Uint8Array(decoded.length);
 for(let i=0;i<decoded.length;i++)bytes[i]=decoded.charCodeAt(i);
 // 48,000 raw bytes (multiple of 2 for PCM16 and 3 for base64) encodes cleanly to 64,000 chars.
 const maxRaw=48000;
 const out:string[]=[];
 for(let offset=0;offset<bytes.length;offset+=maxRaw){
  out.push(encodeBase64Bytes(bytes.subarray(offset,offset+maxRaw)));
 }
 return out;
}

/** Preview SDK; only the existing broker may invoke open/sendAudio. No raw microphone or tool access. */
export function onlineLiveAdapter(controller:FirebaseOnlineController,options:Options){
 const config=Object.freeze({...options});
 const registered=new WeakSet<ServiceRegistry>();
 let session:LiveSession|undefined,closing:Promise<void>|undefined,opening=false;
 const close=()=>{
  const active=session;
  session=undefined;
  if(active&&!closing){
   closing=Promise.resolve(active.close()).catch(()=>{}).finally(()=>{closing=undefined;});
  }
  return closing??Promise.resolve();
 };
 const adapter:LiveAdapter={
  destination:config.destination,backend:config.backend,project:config.project,model:config.model,
  maxBytes:config.maxBytes,maxFrames:config.maxFrames,tools:[],
  open(spec:LiveSpec,signal:AbortSignal):Promise<LiveChannel>{
   if(opening||session||closing||signal.aborted||!config.verified()||spec.tools.length||spec.model!==config.model||spec.project!==config.project||spec.backend!==config.backend||spec.destination!==config.destination||spec.automaticResume||spec.camera)throw new Error('POLICY_DENIED');
   opening=true;
   try{return controller.withApp(signal,(app,registry)=>{
    if(app.options.projectId!==config.project)throw new Error('POLICY_DENIED');
    const lease=AbortSignal.any([signal,registry.signal,AbortSignal.timeout(15000)]);
    const model=getLiveGenerativeModel(createFirebaseAI(app),{
     model:config.model,
     generationConfig:{responseModalities:[ResponseModality.AUDIO],inputAudioTranscription:{},outputAudioTranscription:{}},
    });
    const state:{pending?:Promise<LiveSession>}={};
    if(!registered.has(registry)){
     registered.add(registry);
     registry.add('group07-live',async()=>{
      if(state.pending){
       try{const value=await abortable(state.pending,AbortSignal.timeout(15000));await abortable(value.close(),AbortSignal.timeout(15000));}
       catch{/* settled */}
      }
      await abortable(close(),AbortSignal.timeout(15000));
     });
    }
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
      return value.sendAudioRealtime({mimeType:'audio/pcm;rate=16000',data:encodeBase64Bytes(bytes)});
     },close:terminate};
    }).catch(error=>{
     if(signal.aborted||registry.signal.aborted)throw new Error('CANCELLED');
     mapAIError(error);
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
    if(message.inputTranscription?.text&&!await apply({kind:'chunk',sequence:sequence++,data:{inputTranscript:message.inputTranscription.text.slice(0,4096)}}))break;
    for(const part of message.modelTurn?.parts??[]){
     if('text' in part&&typeof part.text==='string'&&!part.thought&&part.text.trim()){
      if(!await apply({kind:'chunk',sequence:sequence++,data:{text:part.text.slice(0,16384)}}))throw new Error('CANCELLED');
      continue;
     }
     if(!('inlineData' in part)||!part.inlineData)continue;
     const data=part.inlineData;
     if(!(data.mimeType==='audio/pcm'||data.mimeType.startsWith('audio/pcm;')))throw new Error('INVALID_INPUT');
     for(const chunk of splitPcmBase64Chunks(data.data)){
      if(!await apply({kind:'chunk',sequence:sequence++,data:{pcm:chunk}}))throw new Error('CANCELLED');
     }
    }
    if(message.outputTranscription?.text&&!await apply({kind:'chunk',sequence:sequence++,data:{outputTranscript:message.outputTranscription.text.slice(0,4096)}}))break;
    if(message.turnComplete&&!await apply({kind:'chunk',sequence:sequence++,data:{turnComplete:true}}))break;
   }
  }finally{try{void iterator.return?.(undefined).catch(()=>{});}catch{/* settled */}await close();}
 }
 return {adapter,read,close};
}
