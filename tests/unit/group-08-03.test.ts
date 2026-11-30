import { describe,expect,it,afterEach,vi } from 'vitest';
import type { KnowledgeDb } from '../../src/core/storage/db';
import { POLICY_EPOCH } from '../../src/core/storage/db';
import { commitConfigSnapshot,loadConfigSnapshot } from '../../src/core/policy/config-controller';
import { CONFIG_KILL_KEY,setConfigKill } from '../../src/core/policy/config-kill';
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
  expect(effectiveConfig(snapshot,project,now,verified,false,false).live).toBe(true);
  expect(effectiveConfig(snapshot,project,now,{...verified,live:false},false,false).live).toBe(false);
  const emergencySnap=parseConfig({...wire,config:{...DEFAULT_CONFIG,emergency_local_only:true}},project,now,now);
  expect(effectiveConfig(emergencySnap,project,now,verified,false,false).cloud).toBe(false);
  expect(effectiveConfig(emergencySnap,project,now,verified,false,false).live).toBe(false);
 });
 it('detects route and version changes',()=>{
  const snapshot=parseConfig(wire,project,now,now)!;
  expect(configChanged(snapshot,snapshot)).toBe(false);
  expect(configChanged(snapshot,parseConfig({...wire,version:2},project,now,now)!)).toBe(true);
 });
});

const configKey='origin:routingConfig';
function configDb(previous:unknown,epoch=7){
 const rows=new Map<string,unknown>([[POLICY_EPOCH,epoch],[configKey,previous]]);
 const db={
  settings:{get:async(key:string)=>rows.has(key)?{key,value:rows.get(key)}:undefined,
   put:async(row:{key:string;value:unknown})=>{rows.set(row.key,row.value);}},
  transaction:async(_mode:string,_table:unknown,work:()=>Promise<unknown>)=>work(),
 } as unknown as KnowledgeDb;
 vi.stubGlobal('navigator',{locks:{request:async(_name:string,_options:unknown,work:()=>Promise<unknown>)=>work()}});
 return {db,rows};
}
describe('durable configuration fencing',()=>{
 afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
 it('retains version and content history even after the snapshot expires',async()=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  const oldTime=now-CONFIG_MAX_AGE-1;
  const prior=parseConfig({...wire,version:3},project,oldTime,oldTime)!;
  const {db,rows}=configDb(JSON.stringify(prior));
  const signal=new AbortController().signal;
  const apply=(version:number,config=DEFAULT_CONFIG)=>commitConfigSnapshot(db,
   parseConfig({schema:1,version,config},project,now,now)!,project,verified.models,signal,()=>true,7);
  expect(await loadConfigSnapshot(db,project,now)).toBeNull();
  await expect(apply(2)).rejects.toThrow('POLICY_DENIED');
  await expect(apply(3,{...DEFAULT_CONFIG,cloud_enabled:false})).rejects.toThrow('POLICY_DENIED');
  expect(rows.get(configKey)).toBe(JSON.stringify(prior));
  expect(rows.get(POLICY_EPOCH)).toBe(7);
  await expect(apply(3)).resolves.toMatchObject({version:3,fetchedAt:now});
  expect(rows.get(POLICY_EPOCH)).toBe(8);
 });
 it('rejects stale durable epochs and malformed persisted history without a write',async()=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  const next=parseConfig(wire,project,now,now)!;
  const {db,rows}=configDb('invalid',8);
  const apply=(epoch:number)=>commitConfigSnapshot(db,next,project,verified.models,
   new AbortController().signal,()=>true,epoch);
  await expect(apply(7)).rejects.toThrow('POLICY_DENIED');
  await expect(apply(8)).rejects.toThrow('POLICY_DENIED');
  expect(rows.get(configKey)).toBe('invalid');
  expect(rows.get(POLICY_EPOCH)).toBe(8);
 });
});

describe('emergency local-only clearing',()=>{
 afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});
 it('requires the exact current non-emergency persisted snapshot and durable epoch',async()=>{
  vi.spyOn(Date,'now').mockReturnValue(now);
  const saved=parseConfig({...wire,version:4},project,now,now)!;
  const {db,rows}=configDb(JSON.stringify(saved),8);
  rows.set(CONFIG_KILL_KEY,true);
  const signal=new AbortController().signal;
  const clear=(value:typeof saved,expectedEpoch=8)=>setConfigKill(db,false,signal,
   {explicit:true,snapshot:value,project,expectedEpoch,current:()=>true});
  await expect(clear({...saved,version:3})).rejects.toThrow('POLICY_DENIED');
  await expect(clear({...saved,fetchedAt:now-1})).rejects.toThrow('POLICY_DENIED');
  await expect(clear(saved,7)).rejects.toThrow('POLICY_DENIED');
  expect(rows.get(CONFIG_KILL_KEY)).toBe(true);
  expect(rows.get(POLICY_EPOCH)).toBe(8);
  await expect(clear(saved)).resolves.toBeUndefined();
  expect(rows.get(CONFIG_KILL_KEY)).toBe(false);
  expect(rows.get(POLICY_EPOCH)).toBe(9);
 });
});
