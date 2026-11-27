import {freezePayload,readPayload} from './payload';
import type {FrozenPayload,Payload} from './payload';
import {snapshotBinding,maxGrantMs} from './consent';
import type {ConsentStore,GrantBinding,GrantBudget,ReviewApproval} from './consent';
import type {AdmissionRequest} from './egress';
import type {OperationContext} from '../contracts/runtime';
import {activeOperation} from './epoch';

export type ReviewState=Readonly<{status:'review';id:string;candidate:FrozenPayload;budget:GrantBudget;expiresInMs:number}
 |{status:'approved';id:string}|{status:'closed'}>;
type Pending={id:string;context:OperationContext;binding:GrantBinding;candidate:FrozenPayload;budget:GrantBudget;
 expires:number;token?:string};
export interface ReviewAuthority {
 /** Host-only current state and verified provider evidence; never supplied by a model. */
 current(context:OperationContext,binding:GrantBinding):boolean;
 verify(context:OperationContext,binding:GrantBinding,payload:Payload):Promise<Omit<ReviewApproval,'humanConfirmed'>|null>;
}
export class ReviewSession {
 #pending:Pending|undefined;
 #generation=0;
 constructor(private readonly grants:ConsentStore,private readonly authority:ReviewAuthority,
  private readonly cancelGrant:(token:string)=>void){}
 prepare(context:OperationContext,binding:GrantBinding,input:unknown,adapterMaxBytes:number,
  repeat?:Readonly<{uses:number;bytes:number;durationMs:number}>):ReviewState {
  this.close();
  const scope=snapshotBinding(binding);
  if(!activeOperation(context,scope.fence)||context.purpose!=='infer'||
   !this.authority.current(context,scope))throw new Error('POLICY_DENIED');
  const candidate=freezePayload(input,adapterMaxBytes);
  if(scope.sources.some(ref=>candidate.serialized.includes(ref.id)||candidate.serialized.includes(ref.profileId)))throw new Error('POLICY_DENIED');
  const budget=Object.freeze(repeat?{...repeat}:{uses:1,bytes:candidate.bytes,durationMs:maxGrantMs});
  if(!Number.isSafeInteger(budget.uses)||budget.uses<1||budget.uses>10||
   !Number.isSafeInteger(budget.bytes)||budget.bytes<candidate.bytes||budget.bytes>adapterMaxBytes||
   budget.bytes>candidate.bytes*budget.uses||!Number.isSafeInteger(budget.durationMs)||
   budget.durationMs<1||budget.durationMs>maxGrantMs||(scope.sources.length&&budget.uses!==1))
   throw new Error('POLICY_DENIED');
  const expires=Math.min(context.deadline,performance.now()+budget.durationMs);
  this.#pending={id:crypto.randomUUID(),context,binding:scope,candidate,budget,expires};
  return this.state();
 }
 state():ReviewState {
  const pending=this.#pending;
  if(!pending||performance.now()>=pending.expires||
   !this.authority.current(pending.context,pending.binding)){this.close();return {status:'closed'};}
  if(pending.token)return {status:'approved',id:pending.id};
  return {status:'review',id:pending.id,candidate:pending.candidate,budget:pending.budget,
   expiresInMs:Math.max(0,pending.expires-performance.now())};
 }
 async approve(id:string,confirmed:boolean):Promise<boolean>{
  const p=this.#pending,generation=this.#generation;
  if(!p||p.id!==id||confirmed!==true||p.token||this.state().status!=='review')return false;
  try{
   const verified=await this.authority.verify(p.context,p.binding,readPayload(p.candidate));
   if(!verified||this.#pending!==p||this.#generation!==generation||p.token||this.state().status!=='review')return false;
   const durationMs=Math.floor(Math.min(p.budget.durationMs,p.expires-performance.now()));
   if(durationMs<1){this.close();return false;}
   p.token=this.grants.approve(p.context,p.candidate,p.binding,{...verified,humanConfirmed:true},{...p.budget,durationMs});
   return true;
  }catch{if(this.#pending===p)this.close();return false;}
 }
 request(id:string):AdmissionRequest|null{
  const p=this.#pending;
  if(!p||p.id!==id||!p.token||this.state().status!=='approved'||
   !this.grants.valid(p.token,p.context,p.candidate,p.binding))return null;
  return Object.freeze({context:p.context,binding:p.binding,candidate:p.candidate,token:p.token});
 }
 /** Edit, cancel, session replacement and policy invalidation all discard the old candidate. */
 close():void{
  this.#generation++;
  const p=this.#pending;this.#pending=undefined;
  if(p?.token)this.cancelGrant(p.token);
  if(p)this.grants.revokeCandidate(p.candidate);
 }
}
