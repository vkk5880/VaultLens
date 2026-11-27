import { describe,expect,it } from 'vitest';
import { DEFAULT_CONFIG,CONFIG_MAX_AGE,parseConfig,effectiveConfig,configChanged } from '../../src/core/policy/config-snapshot';
const now=1700000000000, project='vault-prod';
const verified={models:[DEFAULT_CONFIG.cloud_model],cloud:true,search:true,urlContext:true,live:true,sync:true};
const wire={schema:1,version:1,config:DEFAULT_CONFIG};
describe('atomic config',()=>{
 it('rejects unknown keys, unsafe ceilings, wrong types and future timestamps',()=>{
  for(const config of [{...DEFAULT_CONFIG,secret:'x'},{...DEFAULT_CONFIG,max_agent_steps:5},{...DEFAULT_CONFIG,cloud_enabled:'true'}])
   expect(parseConfig({...wire,config},project,now,now)).toBeNull();
  expect(parseConfig(wire,project,now+1,now)).toBeNull();
 });
 it('requires fresh project-bound evidence and strict/kill precedence',()=>{
  const snapshot=parseConfig(wire,project,now,now);
  expect(effectiveConfig(snapshot,project,now,verified,false,false).cloud).toBe(true);
  expect(effectiveConfig(snapshot,project,now,verified,true,false).cloud).toBe(false);
  expect(effectiveConfig(snapshot,project,now,verified,false,true).cloud).toBe(false);
  expect(effectiveConfig(snapshot,project,now+CONFIG_MAX_AGE,verified,false,false).cloud).toBe(false);
  expect(effectiveConfig(snapshot,'other',now,verified,false,false).cloud).toBe(false);
  expect(effectiveConfig(snapshot,project,now,verified,false,false,now+1).cloud).toBe(false);
  expect(effectiveConfig(snapshot,project,now,{...verified,models:[]},false,false).cloud).toBe(false);
  expect(effectiveConfig(snapshot,project,now,verified,false,false).live).toBe(false);
 });
 it('detects route and version changes',()=>{
  const snapshot=parseConfig(wire,project,now,now)!;
  expect(configChanged(snapshot,snapshot)).toBe(false);
  expect(configChanged(snapshot,parseConfig({...wire,version:2},project,now,now)!)).toBe(true);
 });
});
