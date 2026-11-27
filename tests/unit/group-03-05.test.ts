import 'fake-indexeddb/auto';
import {describe,it,expect} from 'vitest';
import {openKnowledgeDb} from '../../src/core/storage/db';
import {LocalAudit} from '../../src/core/telemetry/audit';
import {EligibleScope} from '../../src/core/policy/eligible-retrieval';
import {DisclosureMap,externalDenial,validatedToolResult} from '../../src/core/policy/disclosure';
import {createOperation} from '../../src/core/contracts/runtime';

const fence={profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',policyEpoch:1,accountGeneration:0,
 unlockGeneration:0,runtimeGeneration:0};
const ref={id:'1c5788b4-12d3-48b6-b210-4aba0f509346',profileId:fence.profileId,revision:1,policyVersion:1};
const approval={independentPublic:true,humanConfirmed:true,nonPersonal:true,nonConfidential:true};
describe('03.05 exact scope',()=>{
 it('rejects scope widening, source changes and query substitution before ranking',()=>{
  const ctx=createOperation({operationId:crypto.randomUUID(),profileId:fence.profileId,policyEpoch:1,
   configVersion:1,capabilityVersion:1,purpose:'retrieve'},10000,new AbortController().signal);
  const scope=new EligibleScope(ctx,fence,[ref],'Public question',approval);
  expect(scope.allows(ctx,fence,[ref],'Public question')).toBe(true);
  expect(scope.allows(ctx,fence,[],'Public question')).toBe(false);
  expect(scope.allows(ctx,fence,[{...ref,revision:2}],'Public question')).toBe(false);
  expect(scope.allows(ctx,fence,[ref],'Private question')).toBe(false);
  scope.revoke();expect(scope.allows(ctx,fence,[ref],'Public question')).toBe(false);
 });
 it('makes denied and missing evidence externally indistinguishable',()=>{
  const map=new DisclosureMap(fence),alias=map.add(ref,[ref]);
  expect(alias).not.toBe(ref.id);
  expect(map.resolve(alias,fence,()=>false)).toBe(map.resolve('missing',fence,()=>true));
  expect(map.resolve(alias,{...fence,policyEpoch:2},()=>true)).toBeNull();
  expect(externalDenial).toEqual({status:'denied'});
 });
 it('rejects malformed or unapproved tool data',()=>{
  expect(validatedToolResult({secret:'private'},()=>false)).toBeNull();
  expect(validatedToolResult({value:Infinity},()=>true)).toBeNull();
  expect(validatedToolResult({value:2},()=>true)).toEqual({value:2});
 });
});

it('stores bounded redacted local audit events and supports clear',async()=>{
 const db=await openKnowledgeDb(()=>{});
 try{
  const audit=new LocalAudit(db);
  await audit.record(fence,'inference');
  const events=await audit.list(fence.profileId);
  expect(events).toHaveLength(1);
  expect(Object.keys(events[0]!).sort()).toEqual(['category','id','outcome','policyEpoch','reason','timestamp']);
  await expect(audit.append(fence.profileId,{...events[0],prompt:'private'})).rejects.toThrow();
  await audit.clear(fence.profileId);
  expect(await audit.list(fence.profileId)).toEqual([]);
 }finally{db.close();await db.delete();}
});
