import {getGenerativeModel,InferenceMode,Schema,FunctionCallingMode} from 'firebase/ai';
import type {FirebaseOnlineController} from '../../../firebase/online-controller';
import type {TransportAdapter} from '../../policy/egress';
import type {Payload} from '../../policy/payload';
import {aggregatePayloadShape,proposalSchema,PUBLIC_AGGREGATE,publicValueSchema} from '../../tools/cloud-aggregate';
import {createFirebaseAI,DEFAULT_CLOUD_MODEL,mapAIError,responseSource,normalizeResponse} from './hybrid';
import {abortable} from '../../policy/stream';
export interface AggregateTarget{destination:string;backend:string;project:string;model?:string;temperature:number;maxOutputTokens:number;current():boolean}
export function onlineAggregateAdapter(controller:FirebaseOnlineController,target:AggregateTarget):TransportAdapter{
 const resolvedModel=target.model===undefined?DEFAULT_CLOUD_MODEL:target.model;
 const cfg=Object.freeze({...target,model:resolvedModel});
 return Object.freeze({destination:cfg.destination,backend:cfg.backend,project:cfg.project,model:cfg.model,
  purposes:['tool-followup'] as const,mode:'ONLY_IN_CLOUD' as const,grounding:'none' as const,
  tools:[PUBLIC_AGGREGATE],media:false,maxBytes:16384,
  begin(payload:Payload,signal:AbortSignal){
   if(!cfg.model||signal.aborted||!cfg.current()||!aggregatePayloadShape(payload)||payload.destination!==cfg.destination||payload.backend!==cfg.backend||
    payload.project!==cfg.project||payload.model!==cfg.model||payload.config.temperature!==cfg.temperature||
    payload.config.maxOutputTokens!==cfg.maxOutputTokens)throw new Error('POLICY_DENIED');
   const tool=payload.tools[0]!,descriptor=tool.schema as {properties:{column:{enum:string[]}}};
   const aliases=descriptor.properties.column.enum,result=payload.toolResults[0];
   return controller.withApp(signal,(app,registry)=>{
    if(app.options.projectId!==cfg.project||registry.signal.aborted||!cfg.current())throw new Error('POLICY_DENIED');
    const combined=AbortSignal.any([signal,registry.signal,AbortSignal.timeout(45000)]),started=performance.now();
    const model=getGenerativeModel(createFirebaseAI(app),{mode:InferenceMode.ONLY_IN_CLOUD,
     inCloudParams:{model:cfg.model,generationConfig:{temperature:cfg.temperature,maxOutputTokens:cfg.maxOutputTokens},
      tools:[{functionDeclarations:[{name:PUBLIC_AGGREGATE,description:tool.description,parameters:Schema.object({properties:{
       column:Schema.enumString({enum:aliases}),operation:Schema.enumString({enum:['count','sum','avg']})}})}]}],
      toolConfig:{functionCallingConfig:{mode:result?FunctionCallingMode.NONE:FunctionCallingMode.ANY,
       ...(!result?{allowedFunctionNames:[PUBLIC_AGGREGATE]}:{})}}}});
    const input=result?[
     {role:'user' as const,parts:[{type:'text' as const,text:payload.query}]},
     {role:'model' as const,parts:[{type:'functionCall' as const,functionCall:{name:PUBLIC_AGGREGATE,args:proposalSchema.parse(result.arguments)}}]},
     {role:'function' as const,parts:[{type:'functionResponse' as const,functionResponse:{name:PUBLIC_AGGREGATE,response:publicValueSchema.parse(result.result)}}]},
    ]:undefined;
    // Stateless exact reconstruction: no SDK chat history or automatic second request.
    const pending=model.generateContent(input?{contents:input}:payload.query,{signal:combined,timeout:45000});
    return abortable(pending,combined).then(({response})=>{
     if(combined.aborted||!cfg.current()||responseSource(response,'ONLY_IN_CLOUD')!=='IN_CLOUD'||
      response.promptFeedback?.blockReason||String(response.candidates?.[0]?.finishReason)!=='STOP')throw new Error('POLICY_DENIED');
     const calls=response.functionCalls()??[];
     if(!result){
      if(calls.length!==1||calls[0]?.name!==PUBLIC_AGGREGATE)throw new Error('INVALID_INPUT');
      const proposed=proposalSchema.parse(calls[0].args);if(!aliases.includes(proposed.column))throw new Error('POLICY_DENIED');
      return {proposal:proposed};
     }
     if(calls.length)throw new Error('POLICY_DENIED');
     return normalizeResponse(response,'ONLY_IN_CLOUD',started);
    }).catch(error=>{
     if(signal.aborted||registry.signal.aborted)throw new Error('CANCELLED');
     mapAIError(error);
    });
   });
  },
 });
}
