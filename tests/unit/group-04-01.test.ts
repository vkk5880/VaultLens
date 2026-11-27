import {describe,it,expect} from 'vitest';
import {InferenceSource} from 'firebase/ai';
import {normalizeResponse} from '../../src/core/ai/adapters/hybrid';
type Response=Parameters<typeof normalizeResponse>[0];
function response(source:unknown):Response{return {inferenceSource:source,candidates:[{finishReason:'STOP'}],text:()=> 'answer'} as unknown as Response;}
describe('04.01 source boundary',()=>{
 it('accepts observed local source, not requested mode alone',()=>{
  expect(normalizeResponse(response(InferenceSource.ON_DEVICE),'ONLY_ON_DEVICE',performance.now()).observed).toBe('ON_DEVICE');
  expect(()=>normalizeResponse(response(undefined),'ONLY_ON_DEVICE',performance.now())).toThrow('MODEL_UNAVAILABLE');
  expect(()=>normalizeResponse(response(InferenceSource.IN_CLOUD),'ONLY_ON_DEVICE',performance.now())).toThrow('POLICY_DENIED');
 });
});
