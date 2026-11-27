import type {KnowledgeDb} from '../storage/db';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import {proposalSchema,reviewProposal} from './extraction';
import {withWriter} from '../storage/writer-lock';
import {readEpoch} from '../storage/transactions';
import {captureValue} from './capture';
import {normalRecord} from '../storage/schema';
import type {Source} from '../contracts/domain';

export class MemoryProposals {
 constructor(private readonly db:KnowledgeDb,private readonly repo:KnowledgeRepository){}
 private async check(ctx:OperationContext,source:Source){
  await this.repo.assertEpoch(ctx);
  const row=await this.db.normalRecords.get([ctx.profileId,source.id]);
  if(source.profileId!==ctx.profileId||!row||row.value.metadata.revision!==source.revision||
    row.value.metadata.policy.version!==source.policyVersion||!await this.repo.allowed(ctx,row.value.metadata,'read'))throw new Error('STALE_OPERATION');
 }
 async save(ctx:OperationContext,input:unknown){
  const value=proposalSchema.parse(input);
  if(value.status!=='pending'||value.operationId!==ctx.operationId||value.expectedRevision!==value.source.revision||
    Date.parse(value.expiresAt)<=Date.now()||Date.parse(value.expiresAt)>Date.now()+86400000)throw new Error('INVALID_INPUT');
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.proposals],async()=>{
   await this.check(ctx,value.source);
   const prior=await this.db.proposals.get([ctx.profileId,value.id]);
   if(prior){if(JSON.stringify(prior.value)!==JSON.stringify(value))throw new Error('CONFLICT');return;}
   if(await this.db.proposals.where('[profileId+recordId]').equals([ctx.profileId,value.source.id]).count()>=32)throw new Error('QUOTA');
   await this.db.proposals.add({profileId:ctx.profileId,id:value.id,recordId:value.source.id,revision:value.source.revision,policyEpoch:ctx.policyEpoch,value});
  }));
 }
 async reject(ctx:OperationContext,id:string){
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.proposals],async()=>{
   const row=await this.db.proposals.get([ctx.profileId,id]);if(!row)throw new Error('POLICY_DENIED');
   const proposal=proposalSchema.parse(row.value);await this.check(ctx,proposal.source);
   await this.db.proposals.put({...row,value:reviewProposal(proposal,row.revision,Date.now(),'rejected')});
  }));
 }
 /** An explicit reviewed fact can be prepared for canonical CAS. No automatic memory write or policy upgrade. */
 async prepareFact(ctx:OperationContext,id:string,factIndex:number,approved:{subject:string;predicate:string;value:string}){
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.proposals],async()=>{
   const row=await this.db.proposals.get([ctx.profileId,id]);if(!row)throw new Error('POLICY_DENIED');
   const proposal=proposalSchema.parse(row.value);await this.check(ctx,proposal.source);
   if(proposal.status!=='pending'||Date.parse(proposal.expiresAt)<=Date.now()||!Number.isInteger(factIndex)||!proposal.proposed.facts[factIndex])throw new Error('STALE_OPERATION');
   const fact=captureValue(ctx.profileId,{kind:'fact',title:approved.subject,tags:[],fields:{...approved,text:approved.subject+' '+approved.predicate+' '+approved.value},lineage:[proposal.source]});
   return normalRecord.parse({...fact,metadata:{...fact.metadata,id:proposal.id}});
  }));
 }
 async acceptFact(ctx:OperationContext,id:string,factIndex:number,prepared:unknown){
  // The host obtains explicit confirmation of the exact prepared diff before invoking this method.
  return this.repo.save(ctx,prepared,null,{id,factIndex});
 }
}
