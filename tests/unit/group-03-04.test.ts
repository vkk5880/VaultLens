import 'fake-indexeddb/auto';
import {describe,it,expect,vi} from 'vitest';
import {openKnowledgeDb,DEVICE_ONLY} from '../../src/core/storage/db';
import {StrictMode} from '../../src/core/policy/strict-mode';
import {allowsTransfer} from '../../src/core/policy/transfer';
import type {PolicyScope} from '../../src/core/policy/classification';
const scope:PolicyScope={strict:'ONLINE_ALLOWED',vaultUnlocked:true,chatLocalOnly:false,humanConfirmed:true,
 publicReviewed:true,capabilityVerified:true,ciphertextVerified:true,ciphertextOptIn:true};
const policy={storage:'NORMAL',egress:'CIPHERTEXT_ONLY',sync:'CIPHERTEXT_OPT_IN',version:1};
describe('03.04 transfers',()=>{
 it('denies raw and strict ciphertext exports',()=>{
  expect(allowsTransfer({operation:'file-export',policy,secret:false,scope,encrypted:false})).toBe(false);
  expect(allowsTransfer({operation:'file-export',policy,secret:false,scope,encrypted:true})).toBe(true);
  expect(allowsTransfer({operation:'file-export',policy,secret:false,scope:{...scope,strict:'STRICT_PENDING'},encrypted:true})).toBe(false);
 });
 it('rejects unsafe external navigation and NEVER transfers',()=>{
  const publicPolicy={...policy,egress:'APPROVED_CLOUD'};
  expect(allowsTransfer({operation:'external-navigation',policy:publicPolicy,secret:false,scope,encrypted:false,destination:'javascript:alert(1)'})).toBe(false);
  expect(allowsTransfer({operation:'clipboard',policy:{...policy,egress:'NEVER',sync:'NEVER'},secret:false,scope,encrypted:false})).toBe(false);
 });
});

it('persists the strict fence before teardown and remains pending on failed proof',async()=>{
 const original=navigator;
 const locks={request:(_name:string,_options:unknown,work:()=>Promise<unknown>)=>work()};
 vi.stubGlobal('navigator',new Proxy(original,{
  get(target,prop){if(prop==='locks')return locks;const v=Reflect.get(target,prop,target);return typeof v==='function'?v.bind(target):v;},
  has(target,prop){return prop==='locks'||Reflect.has(target,prop);},
 }));
 let db:Awaited<ReturnType<typeof openKnowledgeDb>>|undefined;
 let mode:StrictMode|undefined;
 try{
  db=await openKnowledgeDb(()=>{});
  const host=()=>({fence:{profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',policyEpoch:0,
   accountGeneration:0,unlockGeneration:0,runtimeGeneration:0},sessionId:'1c5788b4-12d3-48b6-b210-4aba0f509346',
   chatId:null,configVersion:1,capabilityVersion:1,chatLocalOnly:false,transportVerified:false});
  const teardown=vi.fn(async(epoch:number)=>{
   expect((await db!.settings.get(DEVICE_ONLY))?.value).toBe(true);
   return {epoch,allContextsClosed:false,strictShellReady:true};
  });
  mode=new StrictMode(db,host,{teardown,canEnable:()=>false},()=>{});
  expect(await mode.boot(new AbortController().signal)).toBe('STRICT_PENDING');
  expect(teardown).toHaveBeenCalledOnce();
  expect(await mode.exit(true,new AbortController().signal)).toBe('STRICT_PENDING');
 }finally{mode?.close();if(db){db.close();await db.delete();}vi.unstubAllGlobals();}
});

it('preserves active static setup across visibilitychange when durable lease matches, and revokes if cleared',async()=>{
 const original=navigator;
 const locks={request:(_name:string,_options:unknown,work:()=>Promise<unknown>)=>work()};
 vi.stubGlobal('navigator',new Proxy(original,{
  get(target,prop){if(prop==='locks')return locks;const v=Reflect.get(target,prop,target);return typeof v==='function'?v.bind(target):v;},
  has(target,prop){return prop==='locks'||Reflect.has(target,prop);},
 }));
 let db:Awaited<ReturnType<typeof openKnowledgeDb>>|undefined;
 let mode:StrictMode|undefined;
 try{
  db=await openKnowledgeDb(()=>{});
  const host=()=>({fence:{profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',policyEpoch:mode?.admittedEpoch??0,
   accountGeneration:0,unlockGeneration:0,runtimeGeneration:0},sessionId:'1c5788b4-12d3-48b6-b210-4aba0f509346',
   chatId:null,configVersion:1,capabilityVersion:1,chatLocalOnly:true,transportVerified:false});
  const teardown=vi.fn(async(epoch:number)=>({epoch,allContextsClosed:true,strictShellReady:true}));
  mode=new StrictMode(db,host,{teardown,canEnable:()=>false},()=>{});
  expect(await mode.boot(new AbortController().signal)).toBe('STRICT_READY');
  const epoch=await mode.beginStaticSetup(true,new AbortController().signal);
  expect(epoch).not.toBeNull();
  expect(mode.staticSetupActive).toBe(true);

  Object.defineProperty(document,'visibilityState',{value:'visible',configurable:true});
  document.dispatchEvent(new Event('visibilitychange'));
  await new Promise(r=>setTimeout(r,30));
  expect(mode.staticSetupActive).toBe(true);

  await db.settings.delete('origin:staticSetupLease');
  document.dispatchEvent(new Event('visibilitychange'));
  await new Promise(r=>setTimeout(r,30));
  expect(mode.staticSetupActive).toBe(false);
 }finally{mode?.close();if(db){db.close();await db.delete();}vi.unstubAllGlobals();}
});
