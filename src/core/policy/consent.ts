import {identity, source} from '../contracts/domain';
import type {Source} from '../contracts/domain';
import {sameFence, validFence, activeOperation} from './epoch';
import type {OperationContext} from '../contracts/runtime';
import type {RuntimeFence} from './epoch';
import {readPayload,obviousSensitiveText,isControlPayload,payloadBudgetLimit} from './payload';
import type {FrozenPayload, Payload} from './payload';

export type GrantBinding=Readonly<{fence:RuntimeFence;sessionId:string;chatId:string|null;
 configVersion:number;capabilityVersion:number;sources:readonly Source[]}>;
export type ReviewApproval=Readonly<{humanConfirmed:boolean;independentPublic:boolean;nonPersonal:boolean;
 nonConfidential:boolean;providerTermsVerified:boolean;adapterVerified:boolean;dualEligible:boolean;
 groundingVerified:boolean;mediaVerified:boolean}>;
type Grant= {context:OperationContext;candidate:FrozenPayload;binding:GrantBinding;expires:number;remainingBytes:number;remainingUses:number};
export type GrantBudget=Readonly<{durationMs:number;uses:number;bytes:number}>;
export type GrantToken=string;
export const maxGrantMs=300000;

const publicOnly=(p:Payload,a:ReviewApproval)=>!obviousSensitiveText(p)&&a.humanConfirmed===true&&a.independentPublic===true&&
 a.nonPersonal===true&&a.nonConfidential===true&&a.providerTermsVerified===true&&a.adapterVerified===true&&
 (p.config.mode==='ONLY_IN_CLOUD'||a.dualEligible===true)&&
 (p.config.grounding==='none'||a.groundingVerified===true)&&(!p.attachments.length||a.mediaVerified===true);

export function snapshotBinding(binding:GrantBinding):GrantBinding {
 if(!validFence(binding.fence)||!identity.safeParse(binding.sessionId).success||
  (binding.chatId!==null&&!identity.safeParse(binding.chatId).success)||
  ![binding.configVersion,binding.capabilityVersion].every(v=>Number.isSafeInteger(v)&&v>0))throw new Error('POLICY_DENIED');
 const sources=source.array().max(20).parse(binding.sources);
 if(sources.some(s=>s.profileId!==binding.fence.profileId))throw new Error('POLICY_DENIED');
 return Object.freeze({...binding,fence:Object.freeze({...binding.fence}),sources:Object.freeze(sources.map(s=>
  Object.freeze({...s,...(s.offsets?{offsets:Object.freeze({...s.offsets})}:{})})))});
}
function sameBinding(a:GrantBinding,b:GrantBinding):boolean {
 return sameFence(a.fence,b.fence)&&a.sessionId===b.sessionId&&a.chatId===b.chatId&&
  a.configVersion===b.configVersion&&a.capabilityVersion===b.capabilityVersion&&
  JSON.stringify(a.sources)===JSON.stringify(b.sources);
}

/** Memory-only host grant store. Reservation belongs inside the admission lock. */
export class ConsentStore {
 #grants=new Map<GrantToken,Grant>();
 approve(context:OperationContext,candidate:FrozenPayload,binding:GrantBinding,approval:ReviewApproval,
  budget:GrantBudget={durationMs:maxGrantMs,uses:1,bytes:candidate.bytes}):GrantToken {
  const payload=readPayload(candidate);
  for(const [token,grant] of this.#grants)if(performance.now()>=grant.expires)this.#grants.delete(token);
  const scope=snapshotBinding(binding);
  if(!this.matchesContext(context,scope,'infer')||!publicOnly(payload,approval)||!['inference','grounding','tool-followup'].includes(payload.purpose)||
   !Number.isSafeInteger(budget.durationMs)||budget.durationMs<1||budget.durationMs>maxGrantMs||
   !Number.isSafeInteger(budget.uses)||budget.uses<1||budget.uses>10||
   !Number.isSafeInteger(budget.bytes)||budget.bytes<candidate.bytes||budget.bytes>candidate.bytes*budget.uses||budget.bytes>payloadBudgetLimit(candidate)||
   scope.sources.some(ref=>candidate.serialized.includes(ref.id)||candidate.serialized.includes(ref.profileId))||
   (scope.sources.length>0&&budget.uses!==1)||this.#grants.size>=64)throw new Error('POLICY_DENIED');
  return this.issue(context,candidate,scope,budget);
 }
 /** Exact non-record setup; the registered adapter and verified online lifecycle still gate dispatch. */
 approveControl(context:OperationContext,candidate:FrozenPayload,binding:GrantBinding,explicit:boolean):GrantToken {
  const payload=readPayload(candidate),scope=snapshotBinding(binding);
  if(!this.matchesContext(context,scope,'probe')||explicit!==true||scope.sources.length!==0||!isControlPayload(payload))throw new Error('POLICY_DENIED');
  for(const [token,grant] of this.#grants)if(performance.now()>=grant.expires)this.#grants.delete(token);
  if(this.#grants.size>=64)throw new Error('POLICY_DENIED');
  return this.issue(context,candidate,scope,{durationMs:maxGrantMs,uses:1,bytes:candidate.bytes});
 }
 private matchesContext(context:OperationContext,binding:GrantBinding,purpose:OperationContext['purpose']):boolean {
  return activeOperation(context,binding.fence)&&context.purpose===purpose&&
   context.configVersion===binding.configVersion&&context.capabilityVersion===binding.capabilityVersion;
 }
 private issue(context:OperationContext,candidate:FrozenPayload,scope:GrantBinding,budget:GrantBudget):GrantToken {
  const token=crypto.randomUUID();
  this.#grants.set(token,{context,candidate,binding:scope,expires:Math.min(context.deadline,performance.now()+budget.durationMs),
   remainingBytes:budget.bytes,remainingUses:budget.uses});
  return token;
 }
 /** Exact repeat only; changing any field requires new review. */
 valid(token:GrantToken,context:OperationContext,candidate:FrozenPayload,binding:GrantBinding):boolean {
  return this.expiresAt(token,context,candidate,binding)!==null;
 }
 expiresAt(token:GrantToken,context:OperationContext,candidate:FrozenPayload,binding:GrantBinding):number|null {
  try{
   const grant=this.#grants.get(token);
   if(!grant)return null;
   if(performance.now()>=grant.expires||grant.remainingUses<1){
    this.#grants.delete(token);return null;
   }
   if(grant.context!==context||grant.candidate!==candidate||
    !sameBinding(grant.binding,snapshotBinding(binding)))return null;
   return activeOperation(context,grant.binding.fence)&&grant.remainingBytes>=grant.candidate.bytes?grant.expires:null;
  }catch{return null;}
 }
 reserve(token:GrantToken,context:OperationContext,candidate:FrozenPayload,binding:GrantBinding):void {
  if(!this.valid(token,context,candidate,binding))throw new Error('POLICY_DENIED');
  const grant=this.#grants.get(token)!;
  grant.remainingUses--;grant.remainingBytes-=candidate.bytes;
  if(!grant.remainingUses||grant.remainingBytes<candidate.bytes)this.#grants.delete(token);
 }
 revoke(token:GrantToken):void{this.#grants.delete(token);}
 revokeCandidate(candidate:FrozenPayload):void{
  for(const [token,grant] of this.#grants)if(grant.candidate===candidate)this.#grants.delete(token);
 }
 revokeAll():void{this.#grants.clear();}
}

/** Optional Live is a separate session contract; it is not an exact future-audio grant. */
export type LiveConsent=Readonly<{durationMs:number;maxBytes:number;maxFrames:number;tools:readonly string[];
 microphone:boolean;camera:false;automaticResume:false}>;
export function validLiveConsent(value:LiveConsent):boolean{
 return Number.isSafeInteger(value.durationMs)&&value.durationMs>0&&value.durationMs<=maxGrantMs&&
  Number.isSafeInteger(value.maxBytes)&&value.maxBytes>0&&value.maxBytes<=16777216&&
  Number.isSafeInteger(value.maxFrames)&&value.maxFrames>0&&value.maxFrames<=30000&&
  value.tools.length<=16&&value.tools.every(t=>/^[A-Za-z0-9_.:-]{1,128}$/.test(t))&&
  typeof value.microphone==='boolean'&&value.camera===false&&value.automaticResume===false;
}
