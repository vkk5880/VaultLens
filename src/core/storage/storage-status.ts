import type {KnowledgeDb} from './db';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from '../knowledge/repository';
export async function storageStatus(db:KnowledgeDb,repo:KnowledgeRepository,ctx:OperationContext){
 await repo.assertEpoch(ctx);
 const manifests=await db.blobManifest.where('profileId').equals(ctx.profileId).toArray();
 const estimate=await navigator.storage?.estimate().catch(()=>null);
 const persisted=await navigator.storage?.persisted().catch(()=>false);
 await repo.assertEpoch(ctx);
 return {allocatedBytes:manifests.reduce((n,m)=>n+m.bytes,0),estimatedQuota:estimate?.quota??null,
  estimatedUsage:estimate?.usage??null,persisted:persisted??false};
}
export async function requestPersistence(){
 if(!navigator.storage?.persist)return 'unsupported' as const;
 try{return await navigator.storage.persist()?'granted' as const:'denied' as const;}
 catch{return 'unavailable' as const;}
}
