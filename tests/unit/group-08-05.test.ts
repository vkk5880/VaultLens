import { describe,expect,it } from 'vitest';
import { additiveUpgrade,schemaCompatible } from '../../src/core/storage/migration-gate';
import { updateStatus,UpdateContextRegistry } from '../../src/sw/update-coordinator';
import { decodeWaitingUpdateStatus } from '../../src/sw/readiness';
const range={min:3,max:3};
const safe={acknowledged:true,activeJobs:0,pendingWrites:0,closed:false};
describe('update and migration gates',()=>{
 it('requires known compatible schema and existing additive migration declarations',()=>{
  expect(schemaCompatible(3,range)).toBe(true);
  expect(schemaCompatible(4,range)).toBe(false);
  expect(additiveUpgrade(1,3)).toBe(true);
  expect(additiveUpgrade(3,4)).toBe(false);
  expect(additiveUpgrade(3,2)).toBe(false);
 });
 it('blocks unacknowledged contexts, writes, and incompatible rollback',()=>{
  expect(updateStatus(true,3,range,[])).toBe('blocked-contexts');
  expect(updateStatus(true,3,range,[{...safe,acknowledged:false}])).toBe('blocked-contexts');
  expect(updateStatus(true,3,range,[{...safe,pendingWrites:1}])).toBe('blocked-jobs');
  expect(updateStatus(true,4,range,[safe])).toBe('blocked-schema');
  expect(updateStatus(true,3,range,[safe])).toBe('close-tabs');
  expect(updateStatus(true,3,range,[{...safe,closed:true}])).toBe('waiting');
 });
});

describe('waiting worker context reports',()=>{
 const report={epoch:4,dbVersion:3,acknowledged:true,activeJobs:0,pendingWrites:0};
 const clients=[{id:'a',type:'window'},{id:'b',type:'window'}],now=1700000000000;
 it('requires every open context to report current schema and epoch',()=>{
  const registry=new UpdateContextRegistry();
  expect(registry.report('a',report,4,now)).toBe(true);
  expect(registry.status(clients,4,range,now)).toBe('blocked-contexts');
  expect(registry.report('b',{...report,epoch:3},4,now)).toBe(false);
  registry.report('b',{...report,dbVersion:2},4,now);
  expect(registry.status(clients,4,range,now)).toBe('blocked-schema');
  registry.report('b',{...report,activeJobs:1},4,now);
  expect(registry.status(clients,4,range,now)).toBe('blocked-jobs');
  registry.report('b',report,4,now);
  expect(registry.status(clients,4,range,now)).toBe('close-tabs');
  expect(registry.status([...clients,{id:'worker',type:'worker'}],4,range,now)).toBe('blocked-contexts');
  expect(registry.status(clients,4,range,now+10000)).toBe('blocked-contexts');
  expect(registry.status(clients,5,range,now)).toBe('blocked-contexts');
 });
});

it('does not trust invalid, current or activation-ready worker responses',()=>{
 expect(decodeWaitingUpdateStatus('close-tabs')).toBe('close-tabs');
 expect(decodeWaitingUpdateStatus('blocked-jobs')).toBe('blocked-jobs');
 for(const value of ['current','waiting','activate',null,{}])expect(decodeWaitingUpdateStatus(value)).toBe('blocked-contexts');
});
