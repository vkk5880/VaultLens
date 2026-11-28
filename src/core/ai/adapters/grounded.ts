import {getAI,getGenerativeModel,GoogleAIBackend,InferenceMode,URLRetrievalStatus} from 'firebase/ai';
import type {Tool} from 'firebase/ai';
import type {FirebaseOnlineController} from '../../../firebase/online-controller';
import type {TransportAdapter} from '../../policy/egress';
import type {Payload} from '../../policy/payload';
import {webToolAllowed} from '../public-web-tools';
import type {WebEvidence,WebFeature} from '../public-web-tools';
import {groundedDisplay,byteSegment} from '../grounding';
import {normalizeResponse,checkSignal} from './hybrid';
import {abortable} from '../../policy/stream';
import type {Model} from './hybrid';

type Response=Awaited<ReturnType<Model['generateContent']>>['response'];
export interface GroundingOptions{
 destination:string;project:string;backend:string;model:string;feature:WebFeature;
 temperature:number;maxOutputTokens:number;evidence:WebEvidence;
 current():boolean;
 stepTimeoutMs?:()=>number;
}
export function normalizeGrounding(response:Response,feature:WebFeature,urls:readonly string[],displayVerified:boolean,started:number){
 const result=normalizeResponse(response,'ONLY_IN_CLOUD',started);
 if(result.finish!=='STOP'||result.blocked||!result.text.trim())throw new Error('MODEL_UNAVAILABLE');
 const candidate=response.candidates?.[0];
 if(!candidate)throw new Error('INVALID_INPUT');
 if(feature==='url-context'){
  const metadata=candidate.urlContextMetadata?.urlMetadata??[];
  if(metadata.length!==urls.length||metadata.some(item=>item.urlRetrievalStatus!==URLRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS||
   typeof item.retrievedUrl!=='string'||!urls.includes(item.retrievedUrl)))throw new Error('MODEL_UNAVAILABLE');
  const retrieved=metadata.map(item=>item.retrievedUrl as string);
  if(new Set(retrieved).size!==urls.length)throw new Error('MODEL_UNAVAILABLE');
  return groundedDisplay({feature,text:result.text,sources:retrieved.map(url=>({url,title:url})),segments:[],retrieved},urls,displayVerified);
 }
 const metadata=candidate.groundingMetadata;
 const chunks=metadata?.groundingChunks,supports=metadata?.groundingSupports,widget=metadata?.searchEntryPoint?.renderedContent;
 if(!chunks?.length||!supports?.length||!widget)throw new Error('MODEL_UNAVAILABLE');
 // Only single plain-text part is accepted until multi-part offsets are independently verified.
 const parts=candidate.content.parts;
 if(parts.length!==1||!('text' in parts[0]!)||parts[0]!.text!==result.text)throw new Error('INVALID_INPUT');
 const sources=chunks.map(item=>({url:item.web?.uri,title:item.web?.title}));
 const segments=supports.map(item=>{
  if(!item.segment||item.segment.partIndex!==0||!item.groundingChunkIndices?.length)throw new Error('INVALID_INPUT');
  const span=byteSegment(result.text,item.segment.startIndex,item.segment.endIndex,item.segment.text);
  if(!span)throw new Error('INVALID_INPUT');
  return {...span,chunks:item.groundingChunkIndices};
 });
 return groundedDisplay({feature,text:result.text,sources,segments,searchWidget:widget},[],displayVerified);
}
/** Standalone, display-only transport. No agent, synthesis, history, storage or index integration.
 * Register only after independent entitlement, terms and compliant renderer verification. */
export function onlineGroundingAdapter(controller:FirebaseOnlineController,options:GroundingOptions):TransportAdapter{
 const config=Object.freeze({...options});
 return Object.freeze({
  destination:config.destination,backend:config.backend,project:config.project,model:config.model,
  purposes:['grounding'] as const,maxBytes:16384,mode:'ONLY_IN_CLOUD' as const,grounding:config.feature,tools:[],media:false,
  begin(payload:Payload,signal:AbortSignal){
   checkSignal(signal);
   if(!config.current()||payload.destination!==config.destination||payload.backend!==config.backend||payload.project!==config.project||
    payload.model!==config.model||payload.config.grounding!==config.feature||payload.config.temperature!==config.temperature||
    payload.config.maxOutputTokens!==config.maxOutputTokens||payload.system||
    !webToolAllowed(payload,config.evidence))throw new Error('POLICY_DENIED');
   return controller.withApp(signal,(app,registry)=>{
    if(app.options.projectId!==config.project)throw new Error('POLICY_DENIED');
    const remaining=config.stepTimeoutMs?.()??45000;
    if(!Number.isFinite(remaining)||remaining<1)throw new Error('TIMEOUT');
    const timeout=Math.floor(Math.min(45000,remaining)),timer=AbortSignal.timeout(timeout);
    const combined=AbortSignal.any([signal,registry.signal,timer]),started=performance.now();
    const tools:Tool[]=config.feature==='search'?[{googleSearch:{}}]:[{urlContext:{}}];
    const model=getGenerativeModel(getAI(app,{backend:new GoogleAIBackend()}),{mode:InferenceMode.ONLY_IN_CLOUD,
     inCloudParams:{model:config.model,tools,generationConfig:{temperature:config.temperature,maxOutputTokens:config.maxOutputTokens}}});
    // Start the reviewed request synchronously inside broker admission; bound SDKs that ignore abort.
    checkSignal(combined);
    return abortable(model.generateContent(payload.query,{signal:combined,timeout}),combined).then(({response})=>{
     checkSignal(combined);
     if(!config.current()||!webToolAllowed(payload,config.evidence))throw new Error('POLICY_DENIED');
     const display=normalizeGrounding(response,config.feature,payload.urls,true,started);
     if(!display)throw new Error('INVALID_INPUT');return display;
    }).catch(()=>{throw new Error(signal.aborted||registry.signal.aborted?'CANCELLED':timer.aborted?'TIMEOUT':'MODEL_UNAVAILABLE');});
   });
  },
 });
}
