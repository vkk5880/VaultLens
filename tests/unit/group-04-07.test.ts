import {describe,it,expect} from 'vitest';
import {publicQuestion,rewriteSchema} from '../../src/core/ai/redaction';
describe('04.07 public candidate guard',()=>{
 it.each(['name@example.com','password: secret','https://example.com/?token=private','+91 99999 99999'])('rejects obvious private data',value=>expect(publicQuestion(value,[])).toBe(false));
 it('rejects explicit omissions and uncertain candidate',()=>{
  expect(publicQuestion('What happened at Alpha Lab?',['Alpha Lab'])).toBe(false);
  expect(rewriteSchema.safeParse({question:'Public policy?',independent:true,uncertain:true}).success).toBe(false);
  expect(publicQuestion('What is a public reimbursement policy?',[])).toBe(true);
 });
});

import {RedactionReviewSession} from '../../src/core/ai/redaction';
import {createOperation} from '../../src/core/contracts/runtime';
import type {ModelResult} from '../../src/core/ai/adapters/hybrid';
import {vi} from 'vitest';
it.each(['ｎａｍｅ＠ｅｘａｍｐｌｅ．ｃｏｍ','https://user:pass@example.org/','pass\u200bword: secret'])('rejects disguised identifier or credential %s',value=>expect(publicQuestion(value,[])).toBe(false));
it('does not let an older local rewrite erase a newer manual candidate',async()=>{
 const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,new AbortController().signal);
 const session=new RedactionReviewSession(ctx,async()=>true,vi.fn());
 let finish!:(value:ModelResult)=>void,started!:()=>void;
 const ready=new Promise<void>(resolve=>{started=resolve;});
 const first=session.rewrite({text:'Local private question',secret:false,omissions:[]},()=>new Promise<ModelResult>(resolve=>{finish=resolve;started();}));
 await ready;
 await session.manual('Public alternative');
 finish({text:'{"question":"Old public candidate","independent":true,"uncertain":false}',observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:1});
 await expect(first).rejects.toThrow('STALE_OPERATION');
 expect(session.preview()?.question).toBe('Public alternative');
});
