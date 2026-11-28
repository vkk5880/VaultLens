import 'fake-indexeddb/auto';
import {describe,it,expect,vi} from 'vitest';
import {openKnowledgeDb} from '../../src/core/storage/db';
import {KnowledgeRepository} from '../../src/core/knowledge/repository';
import {captureValue} from '../../src/core/knowledge/capture';
import {createOperation} from '../../src/core/contracts/runtime';
import {freezePayload,readPayload} from '../../src/core/policy/payload';
import {Revocation} from '../../src/core/policy/revocation';
import {ResultCommitGuard} from '../../src/core/policy/result-commit';
import type {AdmissionCoordinator} from '../../src/core/policy/egress';
const profileId='ad13bf3a-4ba4-4d34-8f41-59e171551df4';
const fence={profileId,policyEpoch:0,accountGeneration:0,unlockGeneration:0,runtimeGeneration:0};
const binding={fence,sessionId:'1c5788b4-12d3-48b6-b210-4aba0f509346',chatId:null,configVersion:1,capabilityVersion:1,sources:[]};
const context=(purpose:'infer'|'mutate')=>createOperation({operationId:crypto.randomUUID(),profileId,policyEpoch:0,
 configVersion:1,capabilityVersion:1,purpose},10000,new AbortController().signal);
describe('03.03 durable result fence',()=>{
 it('only confirms a committed canonical write and rejects reuse',async()=>{
  const locks={request:(_name:string,_options:unknown,work:()=>Promise<unknown>)=>work()};
  const base=globalThis.navigator;
  vi.stubGlobal('navigator',base?new Proxy(base,{
   get(target,prop){if(prop==='locks')return locks;const v=Reflect.get(target,prop,target);return typeof v==='function'?v.bind(target):v;},
   has(target,prop){return prop==='locks'||Reflect.has(target,prop);},
  }):{locks});
  let db:Awaited<ReturnType<typeof openKnowledgeDb>>|undefined;
  const revocation=new Revocation(),original=context('infer'),ticket=revocation.start(original,fence);
  try{
   db=await openKnowledgeDb(()=>{});
   const candidate=freezePayload({purpose:'inference',destination:'https://example.com/generate',backend:'test',project:'test',model:'test',
    system:'',query:'Public example',history:[],snippets:[],attachments:[],tools:[],toolResults:[],
    config:{temperature:0,maxOutputTokens:32,mode:'ONLY_IN_CLOUD',grounding:'none'},urls:[],headers:{}},10000);
   const coordinator:AdmissionCoordinator={run:(_signal,work)=>work(),authorize:async()=>true,current:()=>true};
   const guard=new ResultCommitGuard({context:original,binding,candidate,token:'test-only'},readPayload(candidate),ticket,revocation,coordinator);
   const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
   const note=captureValue(profileId,{kind:'note',title:'Reviewed result',tags:[],fields:{text:'Public result'}});
   expect(guard.committed).toBe(false);
   const receipt=await repo.saveResult(context('mutate'),note,null,guard);
   expect(receipt.policyEpoch).toBe(1);expect(guard.committed).toBe(true);
   expect(await db.normalRecords.count()).toBe(1);
   expect(()=>guard.markCommitted(receipt)).toThrow();
  }finally{revocation.finish(ticket);if(db){db.close();await db.delete();}vi.unstubAllGlobals();}
 });
});

it('allows only one result claim even when authorization checks overlap',async()=>{
 const db=await openKnowledgeDb(()=>{});
 const revocation=new Revocation(),original=context('infer'),ticket=revocation.start(original,fence);
 try{
  const candidate=freezePayload({purpose:'inference',destination:'https://example.com/generate',backend:'test',project:'test',model:'test',
   system:'',query:'Public example',history:[],snippets:[],attachments:[],tools:[],toolResults:[],
   config:{temperature:0,maxOutputTokens:32,mode:'ONLY_IN_CLOUD',grounding:'none'},urls:[],headers:{}},10000);
  let release:()=>void=()=>{};
  const wait=new Promise<void>(resolve=>{release=resolve;});
  const authorize=vi.fn(async()=>{await wait;return true;});
  const coordinator:AdmissionCoordinator={run:(_signal,work)=>work(),authorize,current:()=>true};
  const guard=new ResultCommitGuard({context:original,binding,candidate,token:'test-only'},readPayload(candidate),ticket,revocation,coordinator);
  const first=captureValue(profileId,{kind:'note',title:'First',tags:[],fields:{text:'Public result'}});
  const second=captureValue(profileId,{kind:'note',title:'Second',tags:[],fields:{text:'Public result'}});
  const claims=[guard.claim(db,context('mutate'),first.metadata),guard.claim(db,context('mutate'),second.metadata)];
  try{await vi.waitFor(()=>expect(authorize).toHaveBeenCalledTimes(2));}finally{release();}
  expect((await Promise.all(claims)).filter(Boolean)).toHaveLength(1);
 }finally{revocation.finish(ticket);db.close();await db.delete();}
});
