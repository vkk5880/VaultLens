import {describe,it,expect,vi} from 'vitest';
import {createOperation} from '../../src/core/contracts/runtime';
import {ChatRun} from '../../src/core/ai/chat-run';
import {cloudIntentSchema} from '../../src/core/knowledge/cloud-drafts';
import {ExecutionHistory} from '../../src/core/telemetry/execution';
describe('04.09 chat lifecycle',()=>{
 it('does not persist late results after stop',async()=>{
  const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,new AbortController().signal);
  const emit=vi.fn(),saveLocal=vi.fn(),run=new ChatRun(ctx,{current:async()=>true,emit,saveLocal});
  await run.local(async()=>{run.stop();return {text:'late',observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:1};},[]);
  expect(saveLocal).not.toHaveBeenCalled();
 });
 it('rejects private or extra trace fields',()=>expect(()=>new ExecutionHistory().append({prompt:'secret'})).toThrow());
});

describe('deferred intent',()=>{
 it('contains references only and never serializes a grant or outgoing body',()=>{
  const intent={version:1,intent:'review-cloud',mode:'sanitize-cloud',tier:'VAULT',selectedTurns:[crypto.randomUUID()]};
  expect(cloudIntentSchema.safeParse(intent).success).toBe(true);
  expect(cloudIntentSchema.safeParse({...intent,token:'invalid'}).success).toBe(false);
  expect(cloudIntentSchema.safeParse({...intent,text:'private'}).success).toBe(false);
  expect(cloudIntentSchema.safeParse({...intent,mode:'cloud-only'}).success).toBe(false);
 });
});
