import {getAI,GoogleAIBackend,getGenerativeModel,InferenceMode} from 'firebase/ai';
import type {FirebaseOnlineController} from '../../../firebase/online-controller';
import type {PreparedCloudTransport} from './cloud';
import type {TransportEvent} from '../../policy/stream';
import type {Payload} from '../../policy/payload';
import {generate} from './hybrid';
import type {CloudMediaCapability} from '../media-capability';
export interface CloudMediaTarget{destination:string;backend:string;project:string;model:string;maxBytes:number;
 temperature:number;maxOutputTokens:number;current():boolean;capability:CloudMediaCapability}
/** The broker owns review, grant, admission and cancellation. No SDK handles are initialized here. */
export function onlineCloudMediaAdapter(controller:FirebaseOnlineController,target:CloudMediaTarget):PreparedCloudTransport{
 const config=Object.freeze({...target});
 const adapter:PreparedCloudTransport={destination:config.destination,backend:config.backend,project:config.project,model:config.model,
  maxBytes:Math.min(config.maxBytes,262144),purposes:['inference'] as const,mode:'ONLY_IN_CLOUD' as const,
  grounding:'none' as const,tools:[],media:true,
  prepared:()=>config.current(),
  async prepare(){if(!config.current())throw new Error('POLICY_DENIED');},
  begin(payload:Payload,signal:AbortSignal){
   if(signal.aborted||!config.current()||payload.purpose!=='inference'||payload.config.mode!=='ONLY_IN_CLOUD'||
    payload.destination!==config.destination||payload.model!==config.model||payload.project!==config.project||payload.backend!==config.backend||
    payload.system||payload.config.grounding!=='none'||payload.config.outputConstraint||payload.config.temperature!==config.temperature||
    payload.config.maxOutputTokens!==config.maxOutputTokens||payload.history.length||payload.snippets.length||payload.tools.length||
    payload.toolResults.length||payload.urls.length||!payload.attachments.length||
    payload.attachments.some(a=>!config.capability.current(config.model,a.mime)))throw new Error('POLICY_DENIED');
   return controller.withApp(signal,(app,registry)=>{
    if(app.options.projectId!==config.project||registry.signal.aborted||!config.current())throw new Error('POLICY_DENIED');
    const model=getGenerativeModel(getAI(app,{backend:new GoogleAIBackend()}),{mode:InferenceMode.ONLY_IN_CLOUD,
     inCloudParams:{model:config.model,generationConfig:{temperature:config.temperature,maxOutputTokens:config.maxOutputTokens}}});
    const input=[{type:'text' as const,text:payload.query},...payload.attachments.map(a=>({type:'inlineData' as const,inlineData:{mimeType:a.mime,data:a.base64}}))];
    return generate(model,'ONLY_IN_CLOUD',input,AbortSignal.any([signal,registry.signal]),45000).then(result=>{
     if(result.observed!=='IN_CLOUD'||result.blocked||result.finish!=='STOP')throw new Error('MODEL_UNAVAILABLE');
     return result;
    });
   });
  },
  beginStream(payload:Payload,signal:AbortSignal):AsyncIterable<TransportEvent>{
   const pending=adapter.begin(payload,signal);void pending.catch(()=>{});
   return (async function*(){yield {sequence:0,kind:'complete',data:await pending};})();
  },
 };
 return Object.freeze(adapter);
}
