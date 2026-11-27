import { identity,revision } from '../contracts/domain';
import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeDb } from '../storage/db';
import type { KnowledgeRepository } from './repository';
import { withWriter } from '../storage/writer-lock';
import { readEpoch } from '../storage/transactions';

export class ChatDrafts {
 constructor(private readonly db:KnowledgeDb,private readonly repo:KnowledgeRepository,
 private readonly current:(ctx:OperationContext)=>boolean){}
 private async check(ctx:OperationContext,id:string,expected:number){
  if(!this.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  const row=await this.db.normalRecords.get([ctx.profileId,id]);
  if(!row||row.value.metadata.kind!=='chat'||row.value.metadata.revision!==expected||
    !await this.repo.allowed(ctx,row.value.metadata,'read'))throw new Error('POLICY_DENIED');
 }
 async save(ctx:OperationContext,threadId:string,expected:number,text:string){
  identity.parse(threadId);revision.parse(expected);
  if(typeof text!=='string'||text.length>32768)throw new Error('INVALID_INPUT');
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.drafts],async()=>{
   await this.check(ctx,threadId,expected);
   if(text.length===0)await this.db.drafts.delete([ctx.profileId,threadId]);
   else await this.db.drafts.put({id:threadId,recordId:threadId,profileId:ctx.profileId,revision:expected,policyEpoch:ctx.policyEpoch,text,updatedAt:new Date().toISOString()});
   await this.check(ctx,threadId,expected);
  }));
 }
 async load(ctx:OperationContext,threadId:string,expected:number){
  identity.parse(threadId);revision.parse(expected);
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.drafts],async()=>{
   await this.check(ctx,threadId,expected);
   const row=await this.db.drafts.get([ctx.profileId,threadId]);
   await this.check(ctx,threadId,expected);
   return row?.revision===expected?row.text:null;
  }));
 }
}
