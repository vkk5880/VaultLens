import {z} from 'zod';
import {source,policy,epoch,identity,revision} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import type {KnowledgeRepository} from './repository';
import {withWriter} from '../storage/writer-lock';
import {intersectPolicies} from '../contracts/lineage';
import {currentLineage} from './lineage';
import {validateSourceLocator} from './provenance';

const summarySchema=z.object({text:z.string().min(1).max(8192),sources:z.array(source).min(1).max(128),policy,epoch,modelVersion:z.string().min(1).max(128)}).strict();
export class SummaryStore{
 constructor(private readonly db:KnowledgeDb,private readonly repo:KnowledgeRepository){}
 private async check(ctx:OperationContext,threadId:string,expected:number,value:unknown){
  await this.repo.assertEpoch(ctx);
  const summary=summarySchema.parse(value);
  const thread=await this.db.normalRecords.get([ctx.profileId,threadId]);
  if(!thread||thread.value.metadata.kind!=='chat'||thread.value.metadata.revision!==expected||
    !await this.repo.allowed(ctx,thread.value.metadata,'read')||summary.epoch!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  const threadPolicy=await currentLineage(this.db,thread.value.metadata);
  if(!threadPolicy||summary.policy.storage!=='NORMAL')throw new Error('POLICY_DENIED');
  const policies=[threadPolicy];
  for(const ref of summary.sources){
   const row=await this.db.normalRecords.get([ctx.profileId,ref.id]);
   if(ref.profileId!==ctx.profileId||!row||row.value.metadata.revision!==ref.revision||row.value.metadata.policy.version!==ref.policyVersion||
      !validateSourceLocator(row.value,ref)||!await this.repo.allowed(ctx,row.value.metadata,'read'))throw new Error('STALE_OPERATION');
   const effective=await currentLineage(this.db,row.value.metadata);
   if(!effective||effective.storage!=='NORMAL')throw new Error('POLICY_DENIED');
   policies.push(effective);
  }
  const effective=intersectPolicies(policies,summary.policy.version);
  if(!effective||effective.storage!=='NORMAL'||effective.egress!==summary.policy.egress||effective.sync!==summary.policy.sync)throw new Error('POLICY_DENIED');
  return summary;
 }
 async save(ctx:OperationContext,threadId:string,expected:number,input:unknown){
  identity.parse(threadId);revision.parse(expected);
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.localSummaries],async()=>{
   const value=await this.check(ctx,threadId,expected,input);
   await this.db.localSummaries.put({id:threadId,profileId:ctx.profileId,recordId:threadId,revision:expected,policyEpoch:ctx.policyEpoch,value});
  }));
 }
 async load(ctx:OperationContext,threadId:string,expected:number,modelVersion:string){
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.localSummaries],async()=>{
   const row=await this.db.localSummaries.get([ctx.profileId,threadId]);if(!row||row.revision!==expected||row.policyEpoch!==ctx.policyEpoch)return null;
   const value=await this.check(ctx,threadId,expected,row.value);
   return value.modelVersion===modelVersion?value:null;
  }));
 }
}
