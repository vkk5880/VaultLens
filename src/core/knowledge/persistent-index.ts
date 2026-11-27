import type {KnowledgeDb} from '../storage/db';
import type {IndexGeneration,NormalRecord} from '../storage/schema';
import type {KnowledgeRepository} from './repository';
import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {Capability} from '../contracts/capabilities';
import {canUse} from '../contracts/capabilities';
import {runTypedWorker} from '../contracts/worker-codec';
import {boundedData,defaultWireLimits} from '../contracts/worker-wire';
import {generationCodec} from './persistent-index-codec';
import type {GenerationRequest} from './persistent-index-codec';
import {withWriter} from '../storage/writer-lock';
import {digestBytes} from '../storage/transactions';
import {projectIndexRecord} from './index-projection';
import {INDEX_VERSION} from './index-schema';

export class PersistentIndex {
 constructor(private readonly db:KnowledgeDb,private readonly repo:KnowledgeRepository,
  private readonly current:()=>OperationSnapshot,private readonly capability:()=>Capability|undefined){}
 private async run(ctx:OperationContext,input:GenerationRequest){
  if(!canUse('fts',this.capability(),true))throw new Error('INDEX_UNAVAILABLE');
  const result=await runTypedWorker(()=>new Worker(new URL('../../workers/persistent-index.worker.ts',import.meta.url),{type:'module'}),ctx,this.current,input,generationCodec);
  if(!result.ok)throw new Error(result.error.code);
  if(!canUse('fts',this.capability(),true))throw new Error('INDEX_UNAVAILABLE');
  await this.repo.assertEpoch(ctx);
  return result.value;
 }
 private async fingerprint(records:readonly NormalRecord[]){
  return digestBytes(new TextEncoder().encode(JSON.stringify(records.map(r=>[r.metadata.id,r.metadata.revision,r.metadata.policy.version]).sort((a,b)=>String(a[0]).localeCompare(String(b[0]))))));
 }
 /** Caller never supplies an arbitrary corpus; rebuild from current canonical authorized Normal scope. */
 async rebuild(ctx:OperationContext){
  const snapshot=await this.repo.scanLocal(ctx);
  if(snapshot.partial)throw new Error('INDEX_BUDGET');
  const eligible=new Map(snapshot.records.map(row=>[row.metadata.id,row]));
  const rows=[];
  let projectedBytes=0;
  for(const record of snapshot.records){
   await this.repo.assertEpoch(ctx);
   const row=await projectIndexRecord(record,eligible);
   projectedBytes+=new TextEncoder().encode(JSON.stringify(row)).length;
   if(projectedBytes>defaultWireLimits.jsonBytes-2048)throw new Error('INDEX_BUDGET');
   rows.push(row);
  }
  const generation=crypto.randomUUID(),scopeHash=await this.fingerprint(snapshot.records);
  const scope={profileId:ctx.profileId,policyEpoch:ctx.policyEpoch,scopeHash};
  const request:GenerationRequest={action:'build',generation,...scope,rows};
  if(!boundedData(request,defaultWireLimits.jsonBytes-2048))throw new Error('INDEX_BUDGET');
  const staged:IndexGeneration={profileId:ctx.profileId,id:generation,generation,scopeHash,policyEpoch:ctx.policyEpoch,rows:rows.length,state:'STAGED',version:INDEX_VERSION};
  return navigator.locks.request('vaultlens:index:'+ctx.profileId,{mode:'exclusive',signal:ctx.signal},async()=>{
   await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.indexState],async()=>{
    await this.repo.assertEpoch(ctx);
    if(await this.db.indexState.where('profileId').equals(ctx.profileId).count()>=8)throw new Error('INDEX_CLEANUP_PENDING');
    await this.db.indexState.add(staged);
   }));
   const result=await this.run(ctx,request);
   if(result.action!=='build'||result.count!==rows.length)throw new Error('INDEX_INVALID');
   // Reopen and validate the generation on disk before publishing.
   const reopened=await this.run(ctx,{action:'search',generation,...scope,query:'',limit:1,count:rows.length});
   if(reopened.action!=='search')throw new Error('INDEX_INVALID');
   return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.indexState],async()=>{
    await this.repo.assertEpoch(ctx);
    const current=await this.db.indexState.get([ctx.profileId,generation]);
    if(current?.state!=='STAGED')throw new Error('STALE_OPERATION');
    const previous=await this.db.indexState.where('profileId').equals(ctx.profileId).toArray();
    for(const entry of previous)if(entry.state==='ACTIVE')await this.db.indexState.put({...entry,state:'RETIRED'});
    await this.db.indexState.put({...staged,state:'ACTIVE'});
    return generation;
   }));
  });
 }
 async search(ctx:OperationContext,eligible:readonly NormalRecord[],query:string,limit:number){
  if(!canUse('fts',this.capability(),true))return null;
  const scopeHash=await this.fingerprint(eligible);
  return navigator.locks.request('vaultlens:index:'+ctx.profileId,{mode:'exclusive',signal:ctx.signal},async()=>{
   await this.repo.assertEpoch(ctx);
   const state=(await this.db.indexState.where('profileId').equals(ctx.profileId).toArray()).find(row=>row.state==='ACTIVE');
   if(!state||state.version!==INDEX_VERSION||state.policyEpoch!==ctx.policyEpoch||state.scopeHash!==scopeHash||state.rows!==eligible.length)return null;
   const result=await this.run(ctx,{action:'search',generation:state.generation,profileId:ctx.profileId,policyEpoch:ctx.policyEpoch,scopeHash,query,limit,count:state.rows});
   const ids=new Set(eligible.map(r=>r.metadata.id));
   if(result.action!=='search'||result.rows.some(row=>!ids.has(row.id)))throw new Error('INDEX_INVALID');
   await this.repo.assertEpoch(ctx);
   return result.rows;
  });
 }
 async cleanup(ctx:OperationContext,all=false){
  return navigator.locks.request('vaultlens:index:'+ctx.profileId,{mode:'exclusive',signal:ctx.signal},async()=>{
   await this.repo.assertEpoch(ctx);
   const states=await this.db.indexState.where('profileId').equals(ctx.profileId).toArray();
   for(const state of states){
    if(!all&&state.state==='ACTIVE'&&state.policyEpoch===ctx.policyEpoch&&state.version===INDEX_VERSION)continue;
    const result=await this.run(ctx,{action:'remove',generation:state.generation});
    if(result.action!=='remove')return false;
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.indexState],async()=>{
     await this.repo.assertEpoch(ctx);await this.db.indexState.delete([ctx.profileId,state.id]);
    }));
   }
   return true;
  });
 }
}
