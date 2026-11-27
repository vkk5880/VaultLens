import type {TransportAdapter} from '../core/policy/egress';
import type {Payload} from '../core/policy/payload';
import {freezePayload,isControlPayload,safeHttps} from '../core/policy/payload';
import type {PrivacyRuntime} from '../core/policy/host-runtime';
import type {OperationContext} from '../core/contracts/runtime';
import type {GrantBinding} from '../core/policy/consent';

export type ControlTarget=Readonly<{id:string;destination:string;project:string;purpose:'sdk-setup'|'config'|'token-refresh'|'model-setup'}>;
const maxBytes=4096;
export function controlPayload(target:ControlTarget):Payload{
 if(!safeHttps(target.destination))throw new Error('POLICY_DENIED');
 return {purpose:target.purpose,destination:target.destination,backend:'firebase-control',project:target.project,model:'control-v1',
  system:'',query:'',history:[],snippets:[],attachments:[],tools:[],toolResults:[],urls:[],headers:{},
  config:{temperature:0,maxOutputTokens:1,mode:'ONLY_IN_CLOUD',grounding:'none'}};
}
export async function dispatchControl<T>(runtime:PrivacyRuntime,adapters:Map<string,TransportAdapter>,target:ControlTarget,
 ctx:OperationContext,binding:GrantBinding,explicit:boolean,action:(signal:AbortSignal)=>Promise<T>):Promise<T>{
 if(!explicit||adapters.has(target.id)||runtime.strict.state!=='ONLINE_ALLOWED'||!runtime.current(ctx,binding))throw new Error('POLICY_DENIED');
 const payload=controlPayload(target),candidate=freezePayload(payload,maxBytes);
 let result:T|undefined;
 const adapter:TransportAdapter=Object.freeze({
  destination:target.destination,backend:payload.backend,project:target.project,model:payload.model,purposes:[target.purpose],
  maxBytes,mode:'ONLY_IN_CLOUD',grounding:'none',tools:[],media:false,
  begin:async(value:Payload,signal:AbortSignal)=>{
   if(signal.aborted||!isControlPayload(value)||value.purpose!==target.purpose||value.destination!==target.destination)throw new Error('POLICY_DENIED');
   result=await action(signal);return {ok:true};
  },
 });
 adapters.set(target.id,adapter);
 let token:string|undefined;
 try{
  token=runtime.grants.approveControl(ctx,candidate,binding,explicit);
  const outcome=await runtime.broker.dispatch({context:ctx,binding,candidate,token},target.id,()=>{});
  if(outcome.status!=='applied'||result===undefined||!runtime.current(ctx,binding))throw new Error('CONTROL_FAILED');
  return result;
 }finally{
  if(token)runtime.grants.revoke(token);
  if(adapters.get(target.id)===adapter)adapters.delete(target.id);
 }
}
