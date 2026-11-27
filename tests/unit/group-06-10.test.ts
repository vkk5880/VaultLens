import {describe,it,expect} from 'vitest';
import {mayPruneTombstone,MIN_TOMBSTONE_AGE_MS,requiresFullResync} from '../../src/core/sync/conflicts';
describe('tombstone and generation safety',()=>{
 it('requires age and every active device acknowledgment',()=>{
  const d={active:true,generation:2,acknowledged:true};
  expect(mayPruneTombstone(0,MIN_TOMBSTONE_AGE_MS-1,2,[d],true)).toBe(false);
  expect(mayPruneTombstone(0,MIN_TOMBSTONE_AGE_MS,2,[d],false)).toBe(false);
  expect(mayPruneTombstone(0,MIN_TOMBSTONE_AGE_MS,2,[{...d,acknowledged:false}],true)).toBe(false);
  expect(mayPruneTombstone(0,MIN_TOMBSTONE_AGE_MS,2,[d],true)).toBe(true);
  expect(requiresFullResync(1,2)).toBe(true);
 });
});
