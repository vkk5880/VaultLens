import {describe,expect,it} from 'vitest';
import {StreamBudget} from '../../src/core/policy/stream';
import {Revocation} from '../../src/core/policy/revocation';
import {createOperation} from '../../src/core/contracts/runtime';
const fence={profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',policyEpoch:1,accountGeneration:0,unlockGeneration:0,runtimeGeneration:0};
function start(){
 const revocation=new Revocation();
 const ctx=createOperation({operationId:crypto.randomUUID(),profileId:fence.profileId,policyEpoch:1,configVersion:1,capabilityVersion:1,purpose:'infer'},10000,new AbortController().signal);
 return {revocation,ticket:revocation.start(ctx,fence)};
}
describe('03.03 stream bounds',()=>{
 it('tags events, rejects duplicates, and closes on completion',()=>{
  const {ticket,revocation}=start(),budget=new StreamBudget();
  try{
   const first=budget.accept({sequence:0,kind:'chunk',data:'public'},ticket);
   expect(first.requestId).toBe(ticket.id);expect(first.policyEpoch).toBe(1);
   expect(()=>budget.accept({sequence:0,kind:'chunk',data:'again'},ticket)).toThrow();
   budget.accept({sequence:1,kind:'complete',data:null},ticket);
   expect(budget.complete).toBe(true);
   expect(()=>budget.accept({sequence:2,kind:'chunk',data:'late'},ticket)).toThrow();
  }finally{revocation.finish(ticket);}
 });
 it('rejects malformed and oversized output',()=>{
  const {ticket,revocation}=start();
  try{
   expect(()=>new StreamBudget(5).accept({sequence:0,kind:'chunk',data:'oversize'},ticket)).toThrow();
   expect(()=>new StreamBudget().accept({sequence:0,kind:'tool',data:Infinity},ticket)).toThrow();
  }finally{revocation.finish(ticket);}
 });
});
