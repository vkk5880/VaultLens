import { describe,expect,it } from 'vitest';
import { additiveUpgrade,schemaCompatible } from '../../src/core/storage/migration-gate';
import { updateStatus } from '../../src/sw/update-coordinator';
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
