import {describe,it,expect,vi} from 'vitest';
import {InferenceSource} from 'firebase/ai';
import {normalizeResponse,generate,responseSource} from '../../src/core/ai/adapters/hybrid';
type Response=Parameters<typeof normalizeResponse>[0];
function response(source:unknown):Response{return {inferenceSource:source,candidates:[{finishReason:'STOP'}],text:()=> 'answer'} as unknown as Response;}
describe('04.01 source boundary',()=>{
 it('accepts observed local source, not requested mode alone',()=>{
  expect(normalizeResponse(response(InferenceSource.ON_DEVICE),'ONLY_ON_DEVICE',performance.now()).observed).toBe('ON_DEVICE');
  expect(()=>normalizeResponse(response(undefined),'ONLY_ON_DEVICE',performance.now())).toThrow('MODEL_UNAVAILABLE');
  expect(()=>normalizeResponse(response(InferenceSource.IN_CLOUD),'ONLY_ON_DEVICE',performance.now())).toThrow('POLICY_DENIED');
 });
});

describe('04.01 SDK deadlines',()=>{
 it('bounds stalled SDK calls even if the provider ignores abort',async()=>{
  const model={generateContent:vi.fn(()=>new Promise(()=>{}))} as unknown as Parameters<typeof generate>[0];
  await expect(generate(model,'ONLY_ON_DEVICE','synthetic',new AbortController().signal,10)).rejects.toThrow('TIMEOUT');
 });
 it('does not hand off an invalid deadline',async()=>{
  const send=vi.fn(),model={generateContent:send} as unknown as Parameters<typeof generate>[0];
  await expect(generate(model,'ONLY_ON_DEVICE','synthetic',new AbortController().signal,NaN)).rejects.toThrow('TIMEOUT');
  expect(send).not.toHaveBeenCalled();
 });
});

it('withholds unverified stream source and denies incompatible explicit source',()=>{
 expect(responseSource(response(undefined),'ONLY_ON_DEVICE')).toBe('UNKNOWN');
 expect(responseSource(response(InferenceSource.IN_CLOUD),'PREFER_ON_DEVICE')).toBe('IN_CLOUD');
 expect(()=>responseSource(response(InferenceSource.IN_CLOUD),'ONLY_ON_DEVICE')).toThrow('POLICY_DENIED');
});

import {DeviceAdapter} from '../../src/core/ai/adapters/device';
import {createOperation} from '../../src/core/contracts/runtime';
import {getGenerativeModel} from 'firebase/ai';
vi.mock('firebase/ai',async importOriginal=>{
 const actual=await importOriginal<typeof import('firebase/ai')>();
 return {...actual,getGenerativeModel:vi.fn()};
});
it('does not dispatch when device invalidation occurs during authority lookup',async()=>{
 const send=vi.fn();
 vi.mocked(getGenerativeModel).mockReturnValue({initializeDeviceModel:async()=>{},generateContent:send} as unknown as ReturnType<typeof getGenerativeModel>);
 const activation=Object.getOwnPropertyDescriptor(navigator,'userActivation');
 Object.defineProperty(navigator,'userActivation',{configurable:true,value:{isActive:true}});
 try{
  let resolve!:(allowed:boolean)=>void;
  const adapter=new DeviceAdapter({} as ConstructorParameters<typeof DeviceAdapter>[0],{
   verified:()=>true,prepareAllowed:()=>true,current:()=>new Promise<boolean>(r=>{resolve=r;})
  });
  const signal=new AbortController().signal;
  await adapter.prepare(signal,()=>{});
  const ctx=createOperation({operationId:crypto.randomUUID(),profileId:crypto.randomUUID(),policyEpoch:0,configVersion:1,capabilityVersion:1,purpose:'infer'},120000,signal);
  const pending=adapter.run(ctx,'synthetic');
  adapter.invalidate();resolve(true);
  await expect(pending).rejects.toThrow('STALE_OPERATION');
  expect(send).not.toHaveBeenCalled();
 }finally{
  if(activation)Object.defineProperty(navigator,'userActivation',activation);
  else Reflect.deleteProperty(navigator,'userActivation');
 }
});
