import {z} from 'zod';
import type {OperationContext} from '../contracts/runtime';
import type {Source} from '../contracts/domain';
import {source} from '../contracts/domain';
import type {KnowledgeRepository} from '../knowledge/repository';
import {captureValue} from '../knowledge/capture';
import {normalRecord} from '../storage/schema';
import type {NormalRecord,ReceiptRow} from '../storage/schema';
import {digestBytes} from '../storage/transactions';

const draft=z.object({title:z.string().min(1).max(256),text:z.string().max(4096)}).strict();
type Draft=z.infer<typeof draft>;
type Proposal=Readonly<{action:'create';draft:Draft;lineage:readonly Source[]}
 |{action:'update';target:Source;draft:Draft}|{action:'delete';target:Source}>;
export type MutationPreview=Readonly<{id:string;digest:string;action:Proposal['action'];before:Draft|null;after:Draft|null;tier:'NORMAL';classification:string}>;
export interface MutationAuthority{
 current(ctx:OperationContext):Promise<boolean>;
 deletionVerified():boolean;
 /** Canonical receipt lookup must enforce profile, operation and explicit human authorization. */
 receipt(ctx:OperationContext,digest:string):Promise<ReceiptRow|null>;
 /** Existing Group 02/06 cleanup coordinator, using a fresh fenced context after commit. */
 cleanup(receipt:ReceiptRow):Promise<'cleaned'|'pending'>;
}
export class MutationReviewSession{
 #pending:{preview:MutationPreview;record:NormalRecord;expected:number|null;expires:number}|undefined;
 #inflight:Promise<{receipt:ReceiptRow;cleanup:'cleaned'|'pending'}>|undefined;
 #generation=0;
 constructor(private readonly ctx:OperationContext,private readonly repo:KnowledgeRepository,private readonly authority:MutationAuthority){
  ctx.signal.addEventListener('abort',()=>this.clear(),{once:true});
 }
 private live(){return this.ctx.purpose==='mutate'&&!this.ctx.signal.aborted&&performance.now()<this.ctx.deadline;}
 private async check(){if(!this.live()||!await this.authority.current(this.ctx)||!this.live())throw new Error('POLICY_DENIED');}
 async prepare(proposal:Proposal):Promise<MutationPreview>{
  if(this.#inflight)throw new Error('CONFLICT');
  this.clear();const generation=this.#generation;
  await this.check();if(generation!==this.#generation)throw new Error('STALE_OPERATION');
  let record:NormalRecord,expected:number|null=null,before:Draft|null=null,after:Draft|null=null;
  if(proposal.action==='create'){
   after=draft.parse(proposal.draft);const lineage=source.array().max(32).parse(proposal.lineage);
   record=captureValue(this.ctx.profileId,{kind:'note',title:after.title,tags:[],fields:{text:after.text},lineage});
  }else{
   const target=source.parse(proposal.target);
   if(target.profileId!==this.ctx.profileId)throw new Error('POLICY_DENIED');
   const old=await this.repo.read(this.ctx,target.id);
   if(!old||old.metadata.revision!==target.revision||old.metadata.policy.version!==target.policyVersion)throw new Error('CONFLICT');
   if(old.metadata.kind!=='note')throw new Error('POLICY_DENIED');
   before={title:old.payload.title,text:(old.payload.fields as {text:string}).text};
   expected=old.metadata.revision;
   if(proposal.action==='update'){
    after=draft.parse(proposal.draft);
    record=normalRecord.parse({...old,metadata:{...old.metadata,revision:expected+1,updatedAt:new Date().toISOString()},
     payload:{...old.payload,title:after.title,fields:{text:after.text}}});
   }else record=old;
  }
  const digest=await digestBytes(new TextEncoder().encode(JSON.stringify(proposal.action==='delete'?
   ['delete',record.metadata.id,expected]:[expected,record,null,null])));
  await this.check();if(generation!==this.#generation)throw new Error('STALE_OPERATION');
  const preview=Object.freeze({id:this.ctx.operationId,digest,action:proposal.action,before:before&&Object.freeze(before),
   after:after&&Object.freeze(after),tier:'NORMAL' as const,classification:record.metadata.policy.egress});
  this.#pending={preview,record,expected,expires:Math.min(this.ctx.deadline,performance.now()+60000)};
  return preview;
 }
 confirm(id:string,digest:string,confirmed:boolean){
  const pending=this.#pending;
  if(!pending||confirmed!==true||pending.preview.id!==id||pending.preview.digest!==digest||performance.now()>=pending.expires)
   return Promise.reject(new Error('POLICY_DENIED'));
  if(this.#inflight)return this.#inflight;
  const generation=this.#generation;
  this.#inflight=(async()=>{
   await this.check();
   if(generation!==this.#generation)throw new Error('STALE_OPERATION');
   const prior=await this.authority.receipt(this.ctx,digest);
   await this.check();if(generation!==this.#generation)throw new Error('STALE_OPERATION');
   if(performance.now()>=pending.expires)throw new Error('POLICY_DENIED');
   if(prior)return {receipt:prior,cleanup:await this.authority.cleanup(prior)};
   if(pending.preview.action==='delete'&&!this.authority.deletionVerified())throw new Error('POLICY_DENIED');
   let receipt:ReceiptRow;
   try{
    receipt=pending.preview.action==='delete'?
     await this.repo.fenceDelete(this.ctx,pending.record.metadata.id,pending.expected!):
     await this.repo.save(this.ctx,pending.record,pending.expected);
   }catch{
    // Never issue a second write when the first outcome may have committed.
    const recovered=await this.authority.receipt(this.ctx,digest);
    if(!recovered)throw new Error('CONFLICT');receipt=recovered;
   }
   return {receipt,cleanup:pending.expected===null?'cleaned' as const:await this.authority.cleanup(receipt)};
  })();
  return this.#inflight;
 }
 clear(){this.#generation++;this.#pending=undefined;}
}
