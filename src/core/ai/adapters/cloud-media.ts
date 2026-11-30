import {getGenerativeModel,InferenceMode} from 'firebase/ai';
import type {FirebaseOnlineController} from '../../../firebase/online-controller';
import type {PreparedCloudTransport} from './cloud';
import type {TransportEvent} from '../../policy/stream';
import type {Payload} from '../../policy/payload';
import {createFirebaseAI,DEFAULT_CLOUD_MODEL,generate,mapAIError,streamFromModel} from './hybrid';
import type {ModelResult} from './hybrid';
import type {CloudMediaCapability} from '../media-capability';
export interface CloudMediaTarget{destination:string;backend:string;project:string;model?:string;maxBytes:number;
 temperature:number;maxOutputTokens:number;current():boolean;capability:CloudMediaCapability}
/** The broker owns review, grant, admission and cancellation. No SDK handles are initialized here. */
export function onlineCloudMediaAdapter(controller:FirebaseOnlineController,target:CloudMediaTarget):PreparedCloudTransport{
 const resolvedModel=target.model===undefined?DEFAULT_CLOUD_MODEL:target.model;
 const config=Object.freeze({...target,model:resolvedModel});
 function validatePayload(payload:Payload,signal:AbortSignal){
  if(signal.aborted||!config.model||!config.current()||payload.purpose!=='inference'||payload.config.mode!=='ONLY_IN_CLOUD'||
   payload.destination!==config.destination||payload.model!==config.model||payload.project!==config.project||payload.backend!==config.backend||
   payload.system.length>32768||payload.config.grounding!=='none'||payload.config.outputConstraint||payload.config.temperature!==config.temperature||
   payload.config.maxOutputTokens!==config.maxOutputTokens||payload.history.length>32||
   payload.history.some(turn=>(turn.role!=='user'&&turn.role!=='assistant')||typeof turn.text!=='string'||turn.text.length>32768)||
   payload.snippets.length>20||payload.snippets.some(snippet=>typeof snippet!=='string'||snippet.length>32768)||
   payload.tools.length||payload.toolResults.length||payload.urls.length||!payload.attachments.length||
   payload.attachments.some(a=>!config.capability.current(config.model,a.mime)))throw new Error('POLICY_DENIED');
 }
 function buildInput(payload:Payload){
  const userText=payload.system||payload.snippets.length>0
   ?[
     payload.system?`System instruction: ${payload.system}`:'',
     ...payload.snippets.map((snippet,idx)=>`[Approved Workspace Snippet ${idx+1}]\n${snippet}`),
     payload.query?`User question: ${payload.query}`:'',
    ].filter(Boolean).join('\n\n')
   :payload.query;
  const userParts=[
   {type:'text' as const,text:userText},
   ...payload.attachments.map(a=>({type:'inlineData' as const,inlineData:{mimeType:a.mime,data:a.base64}})),
  ];
  if(payload.history.length===0)return userParts;
  return {
   contents:[
    ...payload.history.map(turn=>({
     role:turn.role==='assistant'?'model' as const:'user' as const,
     parts:[{type:'text' as const,text:turn.text}],
    })),
    {role:'user' as const,parts:userParts},
   ],
  };
 }
 function ensureValidResult(result:ModelResult){
  if(result.observed!=='IN_CLOUD'||result.blocked||(result.finish!=='STOP'&&!(result.finish==='MAX_TOKENS'&&result.text.trim().length>0)))
   throw new Error('MODEL_UNAVAILABLE');
 }
 const adapter:PreparedCloudTransport={destination:config.destination,backend:config.backend,project:config.project,model:config.model,
  maxBytes:Math.min(config.maxBytes,262144),purposes:['inference'] as const,mode:'ONLY_IN_CLOUD' as const,
  grounding:'none' as const,tools:[],media:true,
  prepared:()=>config.current(),
  async prepare(){if(!config.current())throw new Error('POLICY_DENIED');},
  begin(payload:Payload,signal:AbortSignal){
   validatePayload(payload,signal);
   return controller.withApp(signal,(app,registry)=>{
    if(app.options.projectId!==config.project||registry.signal.aborted||!config.current())throw new Error('POLICY_DENIED');
    const model=getGenerativeModel(createFirebaseAI(app),{mode:InferenceMode.ONLY_IN_CLOUD,
     inCloudParams:{model:config.model,generationConfig:{temperature:config.temperature,maxOutputTokens:config.maxOutputTokens}}});
    const input=buildInput(payload);
    return generate(model,'ONLY_IN_CLOUD',input,AbortSignal.any([signal,registry.signal]),45000).then(result=>{
     ensureValidResult(result);
     return result;
    }).catch(error=>mapAIError(error));
   });
  },
  beginStream(payload:Payload,signal:AbortSignal):AsyncIterable<TransportEvent>{
   validatePayload(payload,signal);
   return controller.withApp(signal,(app,registry)=>{
    if(app.options.projectId!==config.project||registry.signal.aborted||!config.current())throw new Error('POLICY_DENIED');
    const model=getGenerativeModel(createFirebaseAI(app),{mode:InferenceMode.ONLY_IN_CLOUD,
     inCloudParams:{model:config.model,generationConfig:{temperature:config.temperature,maxOutputTokens:config.maxOutputTokens}}});
    if(typeof model.generateContentStream==='function'){
     return streamFromModel(model,'ONLY_IN_CLOUD',buildInput(payload),signal,registry.signal,45000,undefined,ensureValidResult);
    }
    const pending=adapter.begin(payload,signal);void pending.catch(()=>{});
    return (async function*():AsyncGenerator<TransportEvent>{yield {sequence:0,kind:'complete',data:await pending};})();
   });
  },
 };
 return Object.freeze(adapter);
}
