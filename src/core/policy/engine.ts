import { record, policy } from '../contracts/domain';
import type { RecordMetadata, Policy } from '../contracts/domain';
import { intersectPolicies, resolveLineage } from '../contracts/lineage';
import type { OperationContext } from '../contracts/runtime';
import { activeOperation, sameFence } from './epoch';
import type { RuntimeFence } from './epoch';
import { permits } from './classification';
import type { PolicyOperation, PolicyScope } from './classification';

export type PolicyDecision = Readonly<{allowed:true}|{allowed:false;reason:'POLICY_DENIED'}>;
const denied:PolicyDecision=Object.freeze({allowed:false,reason:'POLICY_DENIED'});
const allowed:PolicyDecision=Object.freeze({allowed:true});
export type HostPolicyState=Readonly<{fence:RuntimeFence; scope:PolicyScope}>;
function purposeAllows(ctx:OperationContext,op:PolicyOperation):boolean{
 switch(op){
  case 'mutate':return ctx.purpose==='capture'||ctx.purpose==='mutate';
  case 'view':case 'reveal':return ['retrieve','capture','mutate'].includes(ctx.purpose);
  case 'local-read':return ['retrieve','capture','mutate','infer'].includes(ctx.purpose);
  case 'model-read':return ctx.purpose==='infer';
  case 'index':return ctx.purpose==='retrieve'||ctx.purpose==='capture';
  case 'cloud-ai':case 'live':return ctx.purpose==='infer';
  case 'ciphertext-sync':return ctx.purpose==='sync';
  case 'ciphertext-backup':case 'file-export':case 'clipboard':case 'share':case 'external-navigation':return ctx.purpose==='export';
  default:return false;
 }
}

/** Host-only. Metadata and ancestors must come from the current canonical repository. */
export function authorize(ctx:OperationContext, expected:RuntimeFence, host:HostPolicyState,
 root:unknown, ancestors:readonly unknown[], operation:PolicyOperation):PolicyDecision {
 try{
  if(!purposeAllows(ctx,operation)||!activeOperation(ctx,host.fence)||!sameFence(expected,host.fence))return denied;
  const result=record.safeParse(root);
  if(!result.success)return denied;
  const meta=result.data;
  if(meta.profileId!==ctx.profileId||meta.state!=='active')return denied;
  if(meta.kind==='secret'){
   return !meta.lineage.length&&!ancestors.length&&permits(meta.policy,true,operation,host.scope)?allowed:denied;
  }
  const effective=resolveLineage(meta,ancestors);
  return effective&&permits(effective,false,operation,host.scope)?allowed:denied;
 }catch{return denied;}
}

/** Repository already resolves and validates canonical lineage in its transaction. */
export function authorizeResolved(ctx:OperationContext,host:HostPolicyState,meta:RecordMetadata,
 effective:Policy,operation:PolicyOperation):PolicyDecision {
 try{
  const parsed=record.safeParse(meta);
  if(!purposeAllows(ctx,operation)||!activeOperation(ctx,host.fence)||!parsed.success||meta.profileId!==ctx.profileId||meta.state!=='active'||
   !policy.safeParse(effective).success||effective.version!==meta.policy.version)return denied;
  const combined=intersectPolicies([meta.policy,effective],meta.policy.version);
  return combined&&permits(combined,meta.kind==='secret',operation,host.scope)?allowed:denied;
 }catch{return denied;}
}
