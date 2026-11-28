import 'fake-indexeddb/auto';
import {describe,it,expect,vi} from 'vitest';
import {openKnowledgeDb} from '../../src/core/storage/db';
import {normalRecord} from '../../src/core/storage/schema';
import {captureValue} from '../../src/core/knowledge/capture';
import {KnowledgeRepository} from '../../src/core/knowledge/repository';
import {retrieveApprovedPublic} from '../../src/core/knowledge/cloud-retrieval';
import {createOperation} from '../../src/core/contracts/runtime';
import {EligibleScope,exactSnippetsCurrent} from '../../src/core/policy/eligible-retrieval';
import {discloseAggregate} from '../../src/core/policy/disclosure';
import {LocalAudit} from '../../src/core/telemetry/audit';
const profileId='123e4567-e89b-42d3-a456-426614174001';
const fence={profileId,policyEpoch:0,accountGeneration:0,unlockGeneration:0,runtimeGeneration:0};
describe('03.05 exact scope differential',()=>{
 it('private-only corpus changes cannot alter selected public results or serialized snippets',async()=>{
  const locks={request:(_name:string,_options:unknown,work:()=>Promise<unknown>)=>work()};
  const base=globalThis.navigator;
  vi.stubGlobal('navigator',base?new Proxy(base,{
   get(target,prop){if(prop==='locks')return locks;const v=Reflect.get(target,prop,target);return typeof v==='function'?v.bind(target):v;},
   has(target,prop){return prop==='locks'||Reflect.has(target,prop);},
  }):{locks});
  let db:Awaited<ReturnType<typeof openKnowledgeDb>>|undefined;
  try{
   db=await openKnowledgeDb(()=>{});
   const publicNote=captureValue(profileId,{kind:'note',title:'Public',tags:[],fields:{text:'public policy example'}});
   const approved=normalRecord.parse({...publicNote,metadata:{...publicNote.metadata,
    policy:{...publicNote.metadata.policy,egress:'APPROVED_CLOUD'}}});
   const privateNote=captureValue(profileId,{kind:'note',title:'Private',tags:[],fields:{text:'private canary policy example'}});
   await db.normalRecords.add({profileId,id:approved.metadata.id,value:approved,policyEpoch:0});
   const ref={id:approved.metadata.id,profileId,revision:1,policyVersion:1};
   const ctx=createOperation({operationId:crypto.randomUUID(),profileId,policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'retrieve'},10000,new AbortController().signal);
   const scope=new EligibleScope(ctx,fence,[ref],'policy',{independentPublic:true,humanConfirmed:true,nonPersonal:true,nonConfidential:true});
   const repo=new KnowledgeRepository(db,{current:c=>c===ctx,allows:()=>true,allowsCloudScope:(c,s,q)=>scope.allows(c,fence,s,q)});
   const first=await retrieveApprovedPublic(repo,ctx,[ref],'policy');
   await db.normalRecords.add({profileId,id:privateNote.metadata.id,value:privateNote,policyEpoch:0});
   const second=await retrieveApprovedPublic(repo,ctx,[ref],'policy');
   expect(JSON.stringify(second)).toBe(JSON.stringify(first));expect(second).toHaveLength(1);
   const check=(snippets:string[])=>db!.transaction('r',[db!.settings,db!.normalRecords,db!.mutationJournal],async()=>exactSnippetsCurrent(db!,ctx,[ref],snippets));
   expect(await check(['public policy example'])).toBe(true);
   expect(await check(['private canary policy example'])).toBe(false);
   scope.revoke();
   await expect(retrieveApprovedPublic(repo,ctx,[ref],'policy')).rejects.toThrow();
  }finally{if(db){db.close();await db.delete();}vi.unstubAllGlobals();}
 });
 it('suppresses tiny cells and strips internal population metadata',()=>{
  expect(discloseAggregate([{label:'A',value:10,population:1}],5,true,true)).toBeNull();
  expect(discloseAggregate([{label:'A',value:10,population:10}],5,true,true)).toEqual([{label:'A',value:10}]);
  expect(discloseAggregate([{label:'A',value:10,population:10}],5,false,true)).toBeNull();
 });
 it('prunes expired and oldest audit events without returning content',async()=>{
  const db=await openKnowledgeDb(()=>{});
  try{
   const audit=new LocalAudit(db,{days:1,maxEvents:2}),now=Date.now();
   for(let i=0;i<3;i++)await audit.append(profileId,{id:crypto.randomUUID(),category:'inference',outcome:'approved',
    timestamp:now-100+i,policyEpoch:0,reason:'CONSENT'});
   expect(await audit.list(profileId)).toHaveLength(2);
   await db.audit.add({profileId,id:crypto.randomUUID(),category:'inference',outcome:'approved',
    timestamp:now-2*86400000,policyEpoch:0,reason:'CONSENT'});
   expect(await audit.list(profileId)).toHaveLength(2);
   expect(await db.audit.count()).toBe(2);
  }finally{db.close();await db.delete();}
 });
});
