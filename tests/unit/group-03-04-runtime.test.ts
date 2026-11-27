import 'fake-indexeddb/auto';
import {describe,it,expect} from 'vitest';
import {openKnowledgeDb} from '../../src/core/storage/db';
import {PrivacyRuntime} from '../../src/core/policy/host-runtime';

const profileId='ad13bf3a-4ba4-4d34-8f41-59e171551df4';
async function fixture(){
 const db=await openKnowledgeDb(()=>{});
 const runtime=new PrivacyRuntime(db,{profileId,accountGeneration:0,unlockGeneration:0,
  configVersion:1,capabilityVersion:1,chatId:null,chatLocalOnly:true},{
  lifecycle:{teardown:async epoch=>({epoch,allContextsClosed:false,strictShellReady:false}),canEnable:()=>false},
  adapters:new Map(),transportVerified:()=>false,verifyPublic:async()=>null,onInvalidate:()=>{},
 });
 return {runtime,async close(){runtime.close();db.close();await db.delete();}};
}
describe('03.04 host operation lifecycle',()=>{
 it('does not exceed the active limit when operation creation races',async()=>{
  const f=await fixture();
  try{
   const results=await Promise.allSettled(Array.from({length:40},()=>f.runtime.operation('retrieve',10000)));
   expect(results.filter(result=>result.status==='fulfilled')).toHaveLength(32);
   expect(results.filter(result=>result.status==='rejected')).toHaveLength(8);
   const first=results.find(result=>result.status==='fulfilled');
   if(!first||first.status!=='fulfilled')throw new Error('Missing active operation');
   f.runtime.finish(first.value);
   expect(await f.runtime.operation('retrieve',10000)).toBeDefined();
  }finally{await f.close();}
 });
 it('releases externally cancelled operations without requiring manual finish',async()=>{
  const f=await fixture();
  try{
   const controller=new AbortController();
   const contexts=await Promise.all(Array.from({length:32},()=>f.runtime.operation('retrieve',10000,controller.signal)));
   controller.abort();
   expect(contexts.every(ctx=>ctx.signal.aborted)).toBe(true);
   expect(await f.runtime.operation('retrieve',10000)).toBeDefined();
  }finally{await f.close();}
 });
 it('expires abandoned operations and frees capacity',async()=>{
  const f=await fixture();
  try{
   const context=await f.runtime.operation('retrieve',25);
   await new Promise<void>(resolve=>context.signal.addEventListener('abort',()=>resolve(),{once:true}));
   expect(context.signal.aborted).toBe(true);
   expect(()=>f.runtime.binding(context,[])).toThrow();
  }finally{await f.close();}
 });
});
