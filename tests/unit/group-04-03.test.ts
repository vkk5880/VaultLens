import {describe,it,expect} from 'vitest';
import {decideRoute} from '../../src/core/ai/route-policy';
import type {RouteInput} from '../../src/core/ai/route-policy';
import {DEFAULT_CONFIG} from '../../src/core/policy/config-snapshot';
const config={config:DEFAULT_CONFIG,source:'fresh' as const,version:1,fetchedAt:1,cloud:true,search:true,urlContext:true,live:false,sync:false};
const base:RouteInput={mode:'prefer-cloud',kind:'text',strict:false,chatLocalOnly:false,publicEligible:true,exactApproval:true,fallbackVerified:true,config,ready:()=>true};
describe('04.03 pure routing',()=>{
 it('never overrides strict or private input',()=>{
  expect(decideRoute({...base,strict:true}).effective).toBe('ONLY_ON_DEVICE');
  expect(decideRoute({...base,publicEligible:false}).effective).toBe('ONLY_ON_DEVICE');
 });
 it('requires exact approval and fallback proof',()=>{
  expect(decideRoute(base).effective).toBe('PREFER_IN_CLOUD');
  expect(decideRoute({...base,exactApproval:false}).next).toBe('review');
  expect(decideRoute({...base,fallbackVerified:false}).effective).toBe('ONLY_IN_CLOUD');
 });
 it('does not route URL to Nano or auto-send',()=>{
  expect(decideRoute({...base,mode:'auto',kind:'url'}).next).toBe('review');
  expect(decideRoute({...base,kind:'url',strict:true}).effective).toBeNull();
 });
});
