import {describe,it,expect} from 'vitest';
import {createOperation} from '../../src/core/contracts/runtime';
import {retryDelay,QuotaCircuit} from '../../src/core/ai/retry';
describe('04.09 conservative retries',()=>{
 it('never retries dispatched or partial work and caps attempts',()=>{
  const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,new AbortController().signal);
  const safe={status:503,dispatched:false,partial:false};
  expect(retryDelay(ctx,safe,0,()=>0)).toBe(125);
  expect(retryDelay(ctx,{...safe,dispatched:true},0)).toBeNull();
  expect(retryDelay(ctx,{...safe,partial:true},0)).toBeNull();
  expect(retryDelay(ctx,safe,2)).toBeNull();
 });
 it('isolates and expires quota cooldowns',()=>{
  let now=0;const circuit=new QuotaCircuit(()=>now);
  circuit.trip('p','b','m',429);
  expect(circuit.blocked('p','b','m')).toBe(true);
  expect(circuit.blocked('other','b','m')).toBe(false);
  now=30001;expect(circuit.blocked('p','b','m')).toBe(false);
 });
});
