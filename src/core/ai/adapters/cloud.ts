import {getGenerativeModel,InferenceMode} from 'firebase/ai';
import type {AI} from 'firebase/ai';
import type {TransportAdapter} from '../../policy/egress';
import type {Payload} from '../../policy/payload';
import type {FirebaseOnlineController} from '../../../firebase/online-controller';
import type {ServiceRegistry} from '../../../firebase/service-registry';
import {deviceConstraints} from './device';
import {createFirebaseAI,DEFAULT_CLOUD_MODEL,generate,checkSignal,mapAIError,streamFromModel} from './hybrid';
import type {TransportEvent} from '../../policy/stream';
import {abortable} from '../../policy/stream';

export interface PreparedCloudTransport extends TransportAdapter{
 prepare(signal:AbortSignal):Promise<void>;
 prepared():boolean;
}
export interface CloudAdapterOptions{
 destination:string;backend:string;project:string;model?:string;
 mode:Payload['config']['mode'];maxBytes:number;temperature:number;maxOutputTokens:number;
 verified:()=>boolean;fallbackVerified:()=>boolean;
 onFailure?:(status:number)=>void;
 /** Evaluated at actual admission; reserves time for the remaining operation. */
 stepTimeoutMs?:()=>number;
 outputConstraint?:keyof typeof deviceConstraints;
 /** Optional bounded count of approved public workspace snippets for direct cloud RAG. */
 maxApprovedSnippets?:number;
 /** Allow a host-built non-sensitive system instruction (e.g., visual tool formatting guidance) even without RAG snippets. */
 allowSystemInstruction?:boolean;
}
/** Ordinary reviewed text only (or bounded approved-public RAG when `maxApprovedSnippets > 0`). */
export function cloudTextAdapter(ai:AI,registry:ServiceRegistry,options:CloudAdapterOptions):PreparedCloudTransport{
 const resolvedModel=options.model===undefined?DEFAULT_CLOUD_MODEL:options.model;
 const maxSnippets=options.maxApprovedSnippets??0;
 if(!Number.isInteger(maxSnippets)||maxSnippets<0)throw new Error('POLICY_DENIED');
 const config=Object.freeze({...options,model:resolvedModel,maxApprovedSnippets:maxSnippets});
 if(!config.verified()||registry.signal.aborted||!config.model||(config.mode!=='ONLY_IN_CLOUD'&&!config.fallbackVerified())||
  ((config.maxApprovedSnippets>0||config.allowSystemInstruction===true)&&config.outputConstraint!==undefined))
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
 const failed=(error:unknown):never=>mapAIError(error,config.onFailure);
 registry.add((config.maxApprovedSnippets>0?'group04-rag-':config.allowSystemInstruction?'group04-sys-':'group04-ai-')+config.mode+'-'+config.model,()=>{ready=false;});
 function prompt(payload:Payload,signal:AbortSignal){
  checkSignal(signal);
  const snippetsValid=config.maxApprovedSnippets>0
   ?payload.snippets.length<=config.maxApprovedSnippets
   :payload.snippets.length===0;
  const systemValid=(config.maxApprovedSnippets>0||config.allowSystemInstruction===true)
   ?payload.system.length<=32768
   :!payload.system;
  if(!ready||registry.signal.aborted||!config.verified()||(config.mode!=='ONLY_IN_CLOUD'&&!config.fallbackVerified())||payload.purpose!=='inference'||
   payload.model!==config.model||payload.backend!==config.backend||payload.project!==config.project||payload.destination!==config.destination||
   payload.config.mode!==config.mode||payload.config.outputConstraint!==config.outputConstraint||payload.config.grounding!=='none'||payload.config.temperature!==config.temperature||
   payload.config.maxOutputTokens!==config.maxOutputTokens||!snippetsValid||!systemValid||payload.history.length>32||
   payload.history.some(turn=>(turn.role!=='user'&&turn.role!=='assistant')||typeof turn.text!=='string'||turn.text.length>32768)||
   payload.attachments.length||payload.tools.length||payload.toolResults.length||payload.urls.length||!payload.query.trim())
   throw new Error('POLICY_DENIED');
  const userText=payload.system||payload.snippets.length>0
   ?[
     payload.system?`System instruction: ${payload.system}`:'',
     ...payload.snippets.map((snippet,idx)=>`[Approved Workspace Snippet ${idx+1}]\n${snippet}`),
     `User question: ${payload.query}`,
    ].filter(Boolean).join('\n\n')
   :payload.query;
  if(payload.history.length===0)return userText;
  return {
   contents:[
    ...payload.history.map(turn=>({
     role:turn.role==='assistant'?'model' as const:'user' as const,
     parts:[{type:'text' as const,text:turn.text}],
    })),
    {role:'user' as const,parts:[{type:'text' as const,text:userText}]},
   ],
  };
 }
 return Object.freeze({
  destination:config.destination,backend:config.backend,project:config.project,model:config.model,
  purposes:['inference'] as const,maxBytes:config.maxBytes,mode:config.mode,grounding:'none' as const,tools:[],media:false,
  prepared:()=>ready&&!registry.signal.aborted,
  async prepare(signal:AbortSignal){
   if(ready)return;
   if(preparing||signal.aborted||registry.signal.aborted||!config.verified()||!config.fallbackVerified())throw new Error('POLICY_DENIED');
   preparing=true;
   const combined=AbortSignal.any([signal,registry.signal]);
   try{
    const lm=(globalThis as {LanguageModel?:{availability?:()=>Promise<string>|string}}).LanguageModel;
    let shouldInitDevice=true;
    if(lm&&typeof lm.availability==='function'){
     try{
      const avail=await abortable(Promise.resolve(lm.availability()),combined);
      if(avail!=='available'&&!navigator.userActivation?.isActive)shouldInitDevice=false;
     }catch{if(combined.aborted)checkSignal(combined);shouldInitDevice=false;}
    }
    if(shouldInitDevice){
     try{await abortable(model.initializeDeviceModel(()=>{}),combined);}
     catch{if(combined.aborted)checkSignal(combined);}
    }
    checkSignal(combined);
    if(!config.verified()||!config.fallbackVerified())throw new Error('POLICY_DENIED');ready=true;
   }finally{preparing=false;}
  },
  begin(payload:Payload,signal:AbortSignal){
   const input=prompt(payload,signal);
   return generate(model,config.mode,input,AbortSignal.any([signal,registry.signal]),stepTimeout()).catch(failed);
  },
  beginStream(payload:Payload,signal:AbortSignal):AsyncIterable<TransportEvent>{
   const input=prompt(payload,signal),timeout=stepTimeout();
   if(config.outputConstraint)throw new Error('POLICY_DENIED'); // structured responses are complete-only
   return streamFromModel(model,config.mode,input,signal,registry.signal,timeout,config.onFailure);
  },
 });
}

/** Register this inert facade with the existing broker. Firebase handles and SDK
 * model construction are acquired only during admitted synchronous handoff. */
export function onlineCloudAdapter(controller:FirebaseOnlineController,options:CloudAdapterOptions):PreparedCloudTransport{
 const resolvedModel=options.model===undefined?DEFAULT_CLOUD_MODEL:options.model;
 const config=Object.freeze({...options,model:resolvedModel});
 const sessions=new WeakMap<ServiceRegistry,PreparedCloudTransport>();
 let preparedAdapter:PreparedCloudTransport|undefined;
 const use=<T>(signal:AbortSignal,work:(adapter:PreparedCloudTransport)=>T):T=>{
  if(!config.verified()||(config.mode!=='ONLY_IN_CLOUD'&&!config.fallbackVerified()))throw new Error('POLICY_DENIED');
  return controller.withApp(signal,(app,registry)=>{
   if(app.options.projectId!==config.project)throw new Error('POLICY_DENIED');
   let adapter=sessions.get(registry);
   if(!adapter){
    adapter=cloudTextAdapter(createFirebaseAI(app),registry,config);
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
