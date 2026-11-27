import {describe,it,expect} from 'vitest';
import {Revocation} from '../../src/core/policy/revocation';
import {createOperation} from '../../src/core/contracts/runtime';

const fence={profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',policyEpoch:1,accountGeneration:0,
 unlockGeneration:0,runtimeGeneration:0};
const ctx=()=>createOperation({operationId:crypto.randomUUID(),profileId:fence.profileId,policyEpoch:1,
 configVersion:1,capabilityVersion:1,purpose:'infer'},10000,new AbortController().signal);
describe('03.03 revocation',()=>{
 it('rejects duplicate, out-of-order and old-epoch results',()=>{
  const revocation=new Revocation(),ticket=revocation.start(ctx(),fence);
  expect(revocation.consume(ticket,fence,1)).toBe(false);
  expect(revocation.consume(ticket,fence,0)).toBe(true);
  expect(revocation.consume(ticket,fence,0)).toBe(false);
  expect(revocation.consume(ticket,{...fence,policyEpoch:2},1)).toBe(false);
  revocation.finish(ticket);
  expect(revocation.consume(ticket,fence,1)).toBe(false);
 });
 it('cancels every active request when revoked',()=>{
  const revocation=new Revocation(),a=revocation.start(ctx(),fence),b=revocation.start(ctx(),fence);
  revocation.revokeAll();
  expect(a.signal.aborted&&b.signal.aborted).toBe(true);
  expect(revocation.current(a,fence)).toBe(false);
 });
});
