import {describe,it,expect,vi} from 'vitest';
import {createOperation,CHAT_RESPONSE_BYTES} from '../../src/core/contracts/runtime';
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

// Test-only runtime doubles: closing before operation creation must not admit a review.
import {CloudWorkspace} from '../../src/core/ai/cloud-workspace';
import {QuotaCircuit} from '../../src/core/ai/retry';
it('serializes cloud review opening and cancels a late operation',async()=>{
 const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,new AbortController().signal);
 let resolve!:(value:typeof ctx)=>void;
 const operation=vi.fn(()=>new Promise<typeof ctx>(r=>{resolve=r;})),finish=vi.fn(),binding=vi.fn();
 const args=[{}, {operation,finish,binding}, {current:()=>true,providerTerms:()=>true}, new Map(), {}, new QuotaCircuit()] as unknown as ConstructorParameters<typeof CloudWorkspace>;
 const workspace=new CloudWorkspace(...args);
 const first=workspace.prepare('thread',1,'Public question','cloud-only',new AbortController().signal);
 await expect(workspace.prepare('thread',1,'Other question','cloud-only',new AbortController().signal)).rejects.toThrow('POLICY_DENIED');
 workspace.close();resolve(ctx);
 await expect(first).rejects.toThrow('CANCELLED');
 expect(operation).toHaveBeenCalledTimes(1);expect(finish).toHaveBeenCalledWith(ctx);expect(binding).not.toHaveBeenCalled();
});

it('persists a full bounded response and rejects UTF-8 overflow',async()=>{
 for(const [response,allowed] of [['a'.repeat(CHAT_RESPONSE_BYTES),true],['😀'.repeat(CHAT_RESPONSE_BYTES/4+1),false]] as const){
  const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,new AbortController().signal);
  const emit=vi.fn(),saveLocal=vi.fn(),run=new ChatRun(ctx,{current:async()=>true,emit,saveLocal});
  await run.local(async()=>({text:response,observed:'ON_DEVICE',finish:'STOP',blocked:false,elapsedMs:1}),[]);
  expect(saveLocal).toHaveBeenCalledTimes(allowed?1:0);
 }
});

it('does not start a local effect after stop during an asynchronous scope check',async()=>{
 const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,new AbortController().signal);
 let resolve!:(value:boolean)=>void;
 const current=()=>new Promise<boolean>(r=>{resolve=r;});
 const emit=vi.fn(),saveLocal=vi.fn(),model=vi.fn(),run=new ChatRun(ctx,{current,emit,saveLocal});
 const pending=run.local(model,[]);
 run.stop();resolve(true);await pending;
 expect(model).not.toHaveBeenCalled();expect(saveLocal).not.toHaveBeenCalled();
});

it('rejects duplicate starts without closing the original run',async()=>{
 const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,new AbortController().signal);
 const emit=vi.fn(),saveLocal=vi.fn(),run=new ChatRun(ctx,{current:async()=>true,emit,saveLocal});
 const result={text:'answer',observed:'ON_DEVICE' as const,finish:'STOP',blocked:false,elapsedMs:1};
 const model=vi.fn(async()=>result);
 const pending=run.local(model,[]);
 await expect(run.local(model,[])).rejects.toThrow('STALE_OPERATION');
 await pending;expect(model).toHaveBeenCalledTimes(1);expect(saveLocal).toHaveBeenCalledTimes(1);
 expect(emit.mock.calls.map(([event])=>event.kind)).toEqual(['start','final']);
});
