import {describe,it,expect} from 'vitest';
import {createOperation} from '../../src/core/contracts/runtime';
import {InferenceBudget} from '../../src/core/ai/budget';
import {AgentLifecycle} from '../../src/core/ai/agent-state';
function budget(){return new InferenceBudget(createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,new AbortController().signal));}
describe('04.05 shared budget',()=>{
 it('counts repeated attempts and caps rounds',()=>{
  const b=budget();for(let i=0;i<4;i++)b.round();expect(()=>b.round()).toThrow('QUOTA');
  expect(b.attempt('same')).toBe(true);for(let i=0;i<7;i++)expect(b.attempt('same')).toBe(false);
  expect(()=>b.attempt('other')).toThrow('QUOTA');expect(b.repair()).toBe(true);expect(b.repair()).toBe(false);
 });
 it('counts UTF-8 and forbids terminal transitions',()=>{
  const b=budget();expect(b.evidence('é'.repeat(17000))).toBe(false);
  const a=new AgentLifecycle();a.move('CLASSIFY');a.move('CANCELLED');expect(()=>a.move('PLAN')).toThrow();
 });
});
