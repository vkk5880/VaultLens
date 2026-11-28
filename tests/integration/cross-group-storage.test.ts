import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {KnowledgeDb,openKnowledgeDb,POLICY_EPOCH,DEVICE_ONLY} from '../../src/core/storage/db';
import {ChatDrafts} from '../../src/core/knowledge/drafts';
import {captureValue} from '../../src/core/knowledge/capture';
import {createOperation} from '../../src/core/contracts/runtime';
import type {KnowledgeRepository} from '../../src/core/knowledge/repository';

vi.mock('../../src/core/storage/writer-lock',()=>({withWriter:async (_profile:string,signal:AbortSignal,work:()=>Promise<unknown>)=>{
 if(signal.aborted)throw new Error('CANCELLED');
 return work();
}}));
afterEach(async()=>{await Dexie.delete('vaultlens-knowledge');});

describe('canonical storage reconciliation',()=>{
 it('does not initialize a new privacy epoch over an existing draft',async()=>{
  const db=new KnowledgeDb();
  await db.open();
  const profileId=crypto.randomUUID(),id=crypto.randomUUID();
  const draft={profileId,id,recordId:id,revision:1,policyEpoch:7,text:'existing draft',updatedAt:new Date().toISOString()};
  try{await db.drafts.put(draft);}finally{db.close();}
  await expect(openKnowledgeDb(()=>{})).rejects.toThrow('STORAGE_UNAVAILABLE');
  const existing=new KnowledgeDb();
  await existing.open();
  try{
   expect(await existing.drafts.get([profileId,id])).toEqual(draft);
   expect(await existing.settings.get(POLICY_EPOCH)).toBeUndefined();
   expect(await existing.settings.get(DEVICE_ONLY)).toBeUndefined();
  }finally{existing.close();}
 });
 it('keeps ordinary JSON drafts and deferred cloud review intents independent',async()=>{
  const db=await openKnowledgeDb(()=>{});
  const profileId=crypto.randomUUID();
  const value=captureValue(profileId,{kind:'chat',title:'chat',tags:[],fields:{text:'',turns:[]}});
  const {id,revision}=value.metadata;
  const ctx=createOperation({profileId,operationId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'mutate'},90000,new AbortController().signal);
  const repo={allowed:async()=>true} as unknown as KnowledgeRepository;
  const drafts=new ChatDrafts(db,repo,()=>true);
  const intent=JSON.stringify({version:1,intent:'review-cloud',mode:'cloud-only',tier:'NORMAL',selectedTurns:[]});
  try{
   await db.normalRecords.put({profileId,id,value,policyEpoch:0});
   await drafts.save(ctx,id,revision,intent,'message');
   await drafts.save(ctx,id,revision,intent,'cloud-review');
   await drafts.save(ctx,id,revision,'edited message','message');
   expect(await drafts.load(ctx,id,revision,'cloud-review')).toBe(intent);
   expect(await drafts.load(ctx,id,revision,'message')).toBe('edited message');
   await drafts.save(ctx,id,revision,'','cloud-review');
   expect(await drafts.load(ctx,id,revision,'message')).toBe('edited message');
  }finally{db.close();}
 });
});
