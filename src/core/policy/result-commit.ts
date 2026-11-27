import type {OperationContext} from '../contracts/runtime';
import type {RecordMetadata} from '../contracts/domain';
import {matchesSource} from '../contracts/domain';
import type {AdmissionRequest,AdmissionCoordinator} from './egress';
import type {Payload} from './payload';
import type {RequestTicket,Revocation} from './revocation';
import type {KnowledgeDb} from '../storage/db';
import {readEpoch} from '../storage/transactions';

/** Host-only, one-use authorization for an existing canonical writer.
 * No network, crypto or user interaction inside the writer transaction.
 */
export class ResultCommitGuard {
 #used=false;
 constructor(private readonly request:AdmissionRequest,private readonly payload:Payload,
  private readonly ticket:RequestTicket,private readonly revocation:Revocation,
  private readonly coordinator:AdmissionCoordinator){}
 current(ctx:OperationContext):boolean{
  const original=this.request.context;
  return ctx.purpose==='mutate'&&ctx.profileId===original.profileId&&ctx.policyEpoch===original.policyEpoch&&
   ctx.configVersion===original.configVersion&&ctx.capabilityVersion===original.capabilityVersion&&
   !ctx.signal.aborted&&performance.now()<ctx.deadline&&this.coordinator.current(this.request)&&
   this.revocation.current(this.ticket,this.request.binding.fence);
 }
 async claim(db:KnowledgeDb,ctx:OperationContext,metadata:RecordMetadata):Promise<boolean>{
  if(this.#used||!this.current(ctx)||metadata.profileId!==ctx.profileId||
   metadata.policy.storage!=='NORMAL'||metadata.policy.egress!=='NEVER'||metadata.policy.sync!=='NEVER'||
   !['chat','note'].includes(metadata.kind)||
   !this.request.binding.sources.every(ref=>metadata.lineage.some(ancestor=>matchesSource(ref,ancestor))))return false;
  try{
   if(await readEpoch(db)!==ctx.policyEpoch||!await this.coordinator.authorize(this.request,this.payload)||!this.current(ctx))return false;
   this.#used=true;return true;
  }catch{return false;}
 }
}
