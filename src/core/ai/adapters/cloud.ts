import {getAI,GoogleAIBackend,getGenerativeModel,InferenceMode} from 'firebase/ai';
import type {AI} from 'firebase/ai';
import type {TransportAdapter} from '../../policy/egress';
import type {Payload} from '../../policy/payload';
import type {FirebaseOnlineController} from '../../../firebase/online-controller';
import type {ServiceRegistry} from '../../../firebase/service-registry';
import {deviceConstraints} from './device';
import {generate,normalizeResponse,checkSignal,responseSource} from './hybrid';
import type {TransportEvent} from '../../policy/stream';
import {abortable} from '../../policy/stream';

export interface PreparedCloudTransport extends TransportAdapter{
 prepare(signal:AbortSignal):Promise<void>;
 prepared():boolean;
}
export interface CloudAdapterOptions{
 destination:string;backend:string;project:string;model:string;
 mode:Payload['config']['mode'];maxBytes:number;temperature:number;maxOutputTokens:number;
 verified:()=>boolean;fallbackVerified:()=>boolean;
 onFailure?:(status:number)=>void;
 /** Evaluated at actual admission; reserves time for the remaining operation. */
 stepTimeoutMs?:()=>number;
 outputConstraint?:keyof typeof deviceConstraints;
}
/** Ordinary reviewed text only. Grounding, media and tool follow-up have separate gates. */
export function cloudTextAdapter(ai:AI,registry:ServiceRegistry,options:CloudAdapterOptions):PreparedCloudTransport{
 const config=Object.freeze({...options});
 if(!config.verified()||registry.signal.aborted||!config.model||(config.mode!=='ONLY_IN_CLOUD'&&!config.fallbackVerified()))
  throw new Error('POLICY_DENIED');
 const model=getGenerativeModel(ai,{mode:InferenceMode[config.mode],inCloudParams:{model:config.model,
  generationConfig:{temperature:config.temperature,maxOutputTokens:config.maxOutputTokens,
   ...(config.outputConstraint?{responseMimeType:config.outputConstraint==='enum'?'text/x.enum':'application/json',responseSchema:deviceConstraints[config.outputConstraint]}:{})}},
   ...(config.outputConstraint&&config.mode!=='ONLY_IN_CLOUD'?{onDeviceParams:{promptOptions:{responseConstraint:deviceConstraints[config.outputConstraint]}}}:{})});
 let ready=config.mode==='ONLY_IN_CLOUD';
 let preparing=false;
 const stepTimeout=()=>{
  const value=config.stepTimeoutMs?.()??45000;
  if(!Number.isFinite(value)||value<1)throw new Error('TIMEOUT');
  return Math.floor(Math.min(45000,value));
 };
 const failed=(error:unknown):never=>{
  if(error instanceof Error&&['CANCELLED','TIMEOUT','POLICY_DENIED','QUOTA','INVALID_INPUT'].includes(error.message))throw error;
  const raw=error&&typeof error==='object'?error as {status?:unknown;httpStatus?:unknown}:{};
  const status=typeof raw.status==='number'?raw.status:typeof raw.httpStatus==='number'?raw.httpStatus:0;
  config.onFailure?.(status);
  throw new Error(status===429?'QUOTA':[401,403].includes(status)?'POLICY_DENIED':status===400?'INVALID_INPUT':status===408?'TIMEOUT':'MODEL_UNAVAILABLE');
 };
 registry.add('group04-ai-'+config.mode+'-'+config.model,()=>{ready=false;});
 function prompt(payload:Payload,signal:AbortSignal){
  checkSignal(signal);
  if(!ready||registry.signal.aborted||!config.verified()||(config.mode!=='ONLY_IN_CLOUD'&&!config.fallbackVerified())||payload.purpose!=='inference'||
   payload.model!==config.model||payload.backend!==config.backend||payload.project!==config.project||payload.destination!==config.destination||
   payload.config.mode!==config.mode||payload.config.outputConstraint!==config.outputConstraint||payload.config.grounding!=='none'||payload.config.temperature!==config.temperature||
   payload.config.maxOutputTokens!==config.maxOutputTokens||payload.system||payload.history.length||payload.snippets.length||
   payload.attachments.length||payload.tools.length||payload.toolResults.length||payload.urls.length||!payload.query.trim())
   throw new Error('POLICY_DENIED');
  return payload.query;
 }
 return Object.freeze({
  destination:config.destination,backend:config.backend,project:config.project,model:config.model,
  purposes:['inference'] as const,maxBytes:config.maxBytes,mode:config.mode,grounding:'none' as const,tools:[],media:false,
  prepared:()=>ready&&!registry.signal.aborted,
  async prepare(signal:AbortSignal){
   if(ready)return;
   if(preparing||signal.aborted||registry.signal.aborted||!config.verified()||!config.fallbackVerified()||!navigator.userActivation?.isActive)throw new Error('POLICY_DENIED');
   preparing=true;
   const combined=AbortSignal.any([signal,registry.signal]);
   try{
    await abortable(model.initializeDeviceModel(()=>{}),combined);checkSignal(combined);
    if(!config.verified()||!config.fallbackVerified())throw new Error('POLICY_DENIED');ready=true;
   }finally{preparing=false;}
  },
  begin(payload:Payload,signal:AbortSignal){
   const text=prompt(payload,signal);
   return generate(model,config.mode,text,AbortSignal.any([signal,registry.signal]),stepTimeout()).catch(failed);
  },
  beginStream(payload:Payload,signal:AbortSignal):AsyncIterable<TransportEvent>{
   const text=prompt(payload,signal),timeout=stepTimeout(),timer=AbortSignal.timeout(timeout);
   const combined=AbortSignal.any([signal,registry.signal,timer]),started=performance.now();
   if(config.outputConstraint)throw new Error('POLICY_DENIED'); // structured responses are complete-only
   // Start SDK handoff synchronously while the existing broker holds admission.
   const pending=model.generateContentStream(text,{signal:combined,timeout});
   void pending.catch(()=>{});
   return (async function*(){
    let iterator:ReturnType<Awaited<ReturnType<typeof model.generateContentStream>>['stream'][typeof Symbol.asyncIterator]>|undefined;
    try{
     const stream=await abortable(pending,combined);void stream.response.catch(()=>{});
     iterator=stream.stream[Symbol.asyncIterator]();let sequence=0,bytes=0;
     let observed:ReturnType<typeof responseSource>='UNKNOWN',visible=true;
     for(;;){
      const next=await abortable(iterator.next(),combined);if(next.done)break;
      checkSignal(combined);
      const source=responseSource(next.value,config.mode);
      if(source!=='UNKNOWN'){
       if(observed!=='UNKNOWN'&&observed!==source)throw new Error('POLICY_DENIED');
       observed=source;
      }
      const value=next.value.text();bytes+=new TextEncoder().encode(value).length;
      if(bytes>49152)throw new Error('QUOTA');
      if(source==='UNKNOWN')visible=false;
      if(value&&visible)yield {sequence:sequence++,kind:'chunk',data:value};
     }
     const response=await abortable(stream.response,combined);checkSignal(combined);
     const result=normalizeResponse(response,config.mode,started);
     if(observed!=='UNKNOWN'&&observed!==result.observed)throw new Error('POLICY_DENIED');
     yield {sequence,kind:'complete',data:result};
    }catch(error){
     if(signal.aborted||registry.signal.aborted)throw new Error('CANCELLED');
     if(timer.aborted)throw new Error('TIMEOUT');
     failed(error);
    }finally{try{void Promise.resolve(iterator?.return?.(undefined)).catch(()=>{});}catch{/* settled */}}
   })();
  },
 });
}

/** Register this inert facade with the existing broker. Firebase handles and SDK
 * model construction are acquired only during admitted synchronous handoff. */
export function onlineCloudAdapter(controller:FirebaseOnlineController,options:CloudAdapterOptions):PreparedCloudTransport{
 const config=Object.freeze({...options});
 const sessions=new WeakMap<ServiceRegistry,PreparedCloudTransport>();
 let preparedAdapter:PreparedCloudTransport|undefined;
 const use=<T>(signal:AbortSignal,work:(adapter:PreparedCloudTransport)=>T):T=>{
  if(!config.verified()||(config.mode!=='ONLY_IN_CLOUD'&&!config.fallbackVerified()))throw new Error('POLICY_DENIED');
  return controller.withApp(signal,(app,registry)=>{
   if(app.options.projectId!==config.project)throw new Error('POLICY_DENIED');
   let adapter=sessions.get(registry);
   if(!adapter){
    adapter=cloudTextAdapter(getAI(app,{backend:new GoogleAIBackend()}),registry,config);
    sessions.set(registry,adapter);
   }
   preparedAdapter=adapter;return work(adapter);
  });
 };
 return Object.freeze({
  destination:config.destination,backend:config.backend,project:config.project,model:config.model,
  purposes:['inference'] as const,maxBytes:config.maxBytes,mode:config.mode,grounding:'none' as const,tools:[],media:false,
  prepared:()=>config.mode==='ONLY_IN_CLOUD'||preparedAdapter?.prepared()===true,
  prepare:(signal:AbortSignal)=>use(signal,adapter=>adapter.prepare(signal)),
  begin:(payload:Payload,signal:AbortSignal)=>use(signal,adapter=>adapter.begin(payload,signal)),
  beginStream:(payload:Payload,signal:AbortSignal)=>use(signal,adapter=>adapter.beginStream!(payload,signal)),
 });
}
