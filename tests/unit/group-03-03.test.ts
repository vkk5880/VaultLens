import {describe,it,expect,vi} from 'vitest';
import {EgressBroker} from '../../src/core/policy/dispatch';
import {ConsentStore} from '../../src/core/policy/consent';
import {freezePayload} from '../../src/core/policy/payload';
import type {AdmissionCoordinator,TransportAdapter} from '../../src/core/policy/egress';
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

function fixture(){
 const grants=new ConsentStore(),revocation=new Revocation();
 const binding={fence,sessionId:'1c5788b4-12d3-48b6-b210-4aba0f509346',chatId:null,configVersion:1,capabilityVersion:1,sources:[]};
 const candidate=freezePayload({purpose:'inference',destination:'https://example.com/generate',backend:'test',project:'test',
 model:'test-model',system:'',query:'Public test',history:[],snippets:[],attachments:[],tools:[],toolResults:[],
 config:{temperature:0,maxOutputTokens:32,mode:'ONLY_IN_CLOUD',grounding:'none'},urls:[],headers:{}},10000);
 const context=ctx();
 const token=grants.approve(context,candidate,binding,{humanConfirmed:true,independentPublic:true,nonPersonal:true,nonConfidential:true,
 providerTermsVerified:true,adapterVerified:true,dualEligible:false,groundingVerified:false,mediaVerified:false});
 let tail:Promise<unknown>=Promise.resolve(),locked=false,live=true;
 const admission:AdmissionCoordinator={
  run<T>(_signal:AbortSignal,work:()=>Promise<T>){
   const next=tail.catch(()=>{}).then(async()=>{locked=true;try{return await work();}finally{locked=false;}});
   tail=next;return next;
  },authorize:async()=>live,current:()=>live,
 };
 let resolve:(value:unknown)=>void=()=>{};
 const response=new Promise<unknown>(done=>{resolve=done;});
 const begin=vi.fn(()=>{expect(locked).toBe(true);return response;});
 const adapter:TransportAdapter={destination:'https://example.com/generate',backend:'test',project:'test',model:'test-model',
  purposes:['inference'],maxBytes:10000,mode:'ONLY_IN_CLOUD',grounding:'none',tools:[],media:false,begin};
 const audit={record:vi.fn(async()=>{})};
 const broker=new EgressBroker(admission,grants,revocation,audit,new Map([['test',adapter]]));
 return {broker,request:{context,binding,candidate,token},begin,resolve,audit,close:()=>{live=false;},isLocked:()=>locked};
}
it('reserves one grant use and releases admission before awaiting transport',async()=>{
 const f=fixture(),apply=vi.fn();
 const first=f.broker.dispatch(f.request,'test',apply),second=f.broker.dispatch(f.request,'test',apply);
 await vi.waitFor(()=>expect(f.begin).toHaveBeenCalledTimes(1));
 expect(await second).toEqual({status:'denied',potentiallySent:false});
 expect(f.isLocked()).toBe(false);f.resolve('public result');
 expect(await first).toEqual({status:'applied',potentiallySent:true});
 expect(apply).toHaveBeenCalledTimes(1);
});
it('revocation after handoff drops late results without refund',async()=>{
 const f=fixture(),apply=vi.fn();
 const pending=f.broker.dispatch(f.request,'test',apply);
 await vi.waitFor(()=>expect(f.begin).toHaveBeenCalledTimes(1));
 f.close();f.broker.cancelGrant(f.request.token);f.resolve('late');
 expect(await pending).toEqual({status:'cancelled',potentiallySent:true});
 expect(apply).not.toHaveBeenCalled();
});
it('denies a grant copied to another operation',async()=>{
 const f=fixture();
 expect(await f.broker.dispatch({...f.request,context:ctx()},'test',()=>{})).toEqual({status:'denied',potentiallySent:false});
 expect(f.begin).not.toHaveBeenCalled();
});
it('drops results after the consent deadline even before the operation deadline',()=>{
 const revocation=new Revocation(),context=ctx();
 const ticket=revocation.start(context,fence,performance.now()+100);
 const now=vi.spyOn(performance,'now').mockReturnValue(ticket.deadline);
 try{expect(revocation.consume(ticket,fence,0)).toBe(false);}
 finally{now.mockRestore();revocation.finish(ticket);}
});
it('required audit failure prevents handoff',async()=>{
 const f=fixture();f.audit.record.mockRejectedValueOnce(new Error('storage'));
 expect(await f.broker.dispatch(f.request,'test',()=>{})).toEqual({status:'denied',potentiallySent:false});
 expect(f.begin).not.toHaveBeenCalled();
});
