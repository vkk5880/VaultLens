import 'fake-indexeddb/auto';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {webcrypto} from 'node:crypto';
import {openKnowledgeDb} from '../../src/core/storage/db';
import type {KnowledgeDb} from '../../src/core/storage/db';
import {KnowledgeRepository} from '../../src/core/knowledge/repository';
import {captureValue} from '../../src/core/knowledge/capture';
import {readEpoch} from '../../src/core/storage/transactions';
import {createOperation} from '../../src/core/contracts/runtime';

let db:KnowledgeDb;
const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
const other='e4c4d89d-5664-4b54-9bac-3c2a62bf4280';
function context(profileId:string,policyEpoch:number){
 return createOperation({operationId:crypto.randomUUID(),profileId,policyEpoch,configVersion:1,capabilityVersion:1,purpose:'mutate'},30000,new AbortController().signal);
}
beforeEach(async()=>{
 vi.stubGlobal('crypto',webcrypto);
 // Test-only serial lock double; not evidence of real multi-tab locking.
 const original=navigator;
 const tails=new Map<string,Promise<unknown>>();
 vi.stubGlobal('navigator',Object.create(original,{locks:{value:{
  request:(name:string,_options:unknown,work:()=>Promise<unknown>)=>{
   const next=(tails.get(name)??Promise.resolve()).catch(()=>{}).then(work);
   tails.set(name,next);return next;
  },
 }}}));
 db=await openKnowledgeDb(()=>{throw new Error('blocked');});
});
afterEach(async()=>{try{if(db){db.close();await db.delete();}}finally{vi.unstubAllGlobals();}});
it('isolates profile keys and fences reads after mutation',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const initial=await readEpoch(db);
 const ctx=context(profile,initial);
 const record=captureValue(profile,{kind:'note',title:'one',tags:[],fields:{text:'private'}});
 const receipt=await repo.save(ctx,record,null);
 expect(receipt.policyEpoch).toBe(initial+1);
 await expect(repo.read(ctx,record.metadata.id)).rejects.toThrow('STALE_OPERATION');
 expect(await repo.read(context(other,receipt.policyEpoch),record.metadata.id)).toBeNull();
 expect((await repo.read(context(profile,receipt.policyEpoch),record.metadata.id))?.payload.title).toBe('one');
 expect(await db.outbox.count()).toBe(0);
});
it('a durable delete fence denies canonical reads before cleanup',async()=>{
 const repo=new KnowledgeRepository(db,{current:()=>true,allows:()=>true});
 const record=captureValue(profile,{kind:'note',title:'one',tags:[],fields:{text:'private'}});
 const receipt=await repo.save(context(profile,await readEpoch(db)),record,null);
 const deleted=await repo.fenceDelete(context(profile,receipt.policyEpoch),record.metadata.id,1);
 expect(await repo.read(context(profile,deleted.policyEpoch),record.metadata.id)).toBeNull();
 expect((await db.mutationJournal.where('[profileId+id]').equals([profile,record.metadata.id]).first())?.state).toBe('FENCED');
});
