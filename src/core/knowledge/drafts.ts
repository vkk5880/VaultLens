import { CHAT_DRAFT_LIMIT } from '../contracts/runtime';
import type { DraftRow } from '../storage/schema';
import { identity,revision } from '../contracts/domain';
import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeDb } from '../storage/db';
import type { KnowledgeRepository } from './repository';
import { withWriter } from '../storage/writer-lock';
import { readEpoch } from '../storage/transactions';
import {cloudIntentSchema} from './cloud-drafts';

type DraftKind='message'|'cloud-review';
const cloudKey=(thread:string)=>'cloud-review:'+thread;
function legacyIntent(row:DraftRow){
 if(row.kind==='cloud-review')return true;
 if(row.kind==='message')return false;
 try{return cloudIntentSchema.safeParse(JSON.parse(row.text)).success;}catch{return false;}
}

export class ChatDrafts {
 constructor(private readonly db:KnowledgeDb,private readonly repo:KnowledgeRepository,
 private readonly current:(ctx:OperationContext)=>boolean){}
 private async check(ctx:OperationContext,id:string,expected:number){
  if(!this.current(ctx)||ctx.signal.aborted||performance.now()>=ctx.deadline||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  const row=await this.db.normalRecords.get([ctx.profileId,id]);
  if(!row||row.value.metadata.kind!=='chat'||row.value.metadata.revision!==expected||
    !await this.repo.allowed(ctx,row.value.metadata,'read'))throw new Error('POLICY_DENIED');
 }
 async save(ctx:OperationContext,threadId:string,expected:number,text:string,kind:DraftKind='message'){
  identity.parse(threadId);revision.parse(expected);
  if(typeof text!=='string'||text.length>CHAT_DRAFT_LIMIT)throw new Error('INVALID_INPUT');
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.drafts],async()=>{
   await this.check(ctx,threadId,expected);
   const legacy=await this.db.drafts.get([ctx.profileId,threadId]);
   if(legacy&&legacyIntent(legacy)){
    const key=cloudKey(threadId);
    if(!await this.db.drafts.get([ctx.profileId,key]))await this.db.drafts.put({...legacy,id:key,kind:'cloud-review'});
    await this.db.drafts.delete([ctx.profileId,threadId]);
   }
   const id=kind==='cloud-review'?cloudKey(threadId):threadId;
   if(text.length===0)await this.db.drafts.delete([ctx.profileId,id]);
   else await this.db.drafts.put({id,recordId:threadId,profileId:ctx.profileId,revision:expected,policyEpoch:ctx.policyEpoch,text,kind,updatedAt:new Date().toISOString()});
   await this.check(ctx,threadId,expected);
  }));
 }
 async load(ctx:OperationContext,threadId:string,expected:number,kind:DraftKind='message'){
  identity.parse(threadId);revision.parse(expected);
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.drafts],async()=>{
   await this.check(ctx,threadId,expected);
   const legacy=await this.db.drafts.get([ctx.profileId,threadId]);
   const oldIntent=legacy&&legacyIntent(legacy);
   const row=kind==='cloud-review'?(await this.db.drafts.get([ctx.profileId,cloudKey(threadId)])??(oldIntent?legacy:undefined)):(oldIntent?undefined:legacy);
   await this.check(ctx,threadId,expected);
   return row?.recordId===threadId&&row.revision===expected&&row.policyEpoch===ctx.policyEpoch&&
    (row.kind===undefined||row.kind===kind)?row.text:null;
  }));
 }
}
