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
