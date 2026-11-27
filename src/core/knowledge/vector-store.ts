import type {KnowledgeDb} from '../storage/db';
import type {KnowledgeRepository} from './repository';
import type {OperationContext} from '../contracts/runtime';
import {MODEL_VERSION,vectorSchema} from './embedding-codec';
import {withWriter} from '../storage/writer-lock';
import {cosine} from './semantic';

export class NormalVectors{
 constructor(private readonly db:KnowledgeDb,private readonly repo:KnowledgeRepository){}
 async save(ctx:OperationContext,id:string,revision:number,input:unknown){
  const vector=vectorSchema.parse(input);
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.normalRecords,this.db.normalVectors],async()=>{
   await this.repo.assertEpoch(ctx);
   const row=await this.db.normalRecords.get([ctx.profileId,id]);
   if(!row||row.value.metadata.revision!==revision||!await this.repo.allowed(ctx,row.value.metadata,'read'))throw new Error('POLICY_DENIED');
   if(await this.db.normalVectors.where('profileId').equals(ctx.profileId).count()>=10000&&!await this.db.normalVectors.get([ctx.profileId,id]))throw new Error('QUOTA');
   await this.db.normalVectors.put({profileId:ctx.profileId,id,recordId:id,revision,policyVersion:row.value.metadata.policy.version,
    policyEpoch:ctx.policyEpoch,modelVersion:MODEL_VERSION,vector});
  }));
 }
 async search(ctx:OperationContext,query:unknown,eligible:readonly string[]){
  const vector=vectorSchema.parse(query);
  if(eligible.length>1000||new Set(eligible).size!==eligible.length)throw new Error('INVALID_INPUT');
  return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.normalVectors],async()=>{
   await this.repo.assertEpoch(ctx);const results:{id:string;score:number}[]=[];
   for(const id of eligible){
    const row=await this.db.normalRecords.get([ctx.profileId,id]);
    if(!row||!await this.repo.allowed(ctx,row.value.metadata,'read'))throw new Error('POLICY_DENIED');
    const embedding=await this.db.normalVectors.get([ctx.profileId,id]);
    if(!embedding||embedding.revision!==row.value.metadata.revision||embedding.policyVersion!==row.value.metadata.policy.version||
      embedding.modelVersion!==MODEL_VERSION||embedding.policyEpoch!==ctx.policyEpoch)continue;
    results.push({id,score:cosine(vector,vectorSchema.parse(embedding.vector))});
   }
   await this.repo.assertEpoch(ctx);
   return results.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id)).slice(0,20);
  }));
 }
}
