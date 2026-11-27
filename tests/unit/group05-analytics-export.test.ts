import {describe,it,expect} from 'vitest';
import {csvField,prepareAnalyticsCsv} from '../../src/core/tools/analytics-export';
describe('analytics CSV export',()=>{
 it('neutralizes formula-like labels and escapes quotes',()=>{
  expect(csvField('  =1+1')).toBe('"\'  =1+1"');
  expect(csvField('a"b')).toBe('"a""b"');
  expect(csvField('-12.50',false)).toBe('"-12.50"');
 });
 it('requires explicit authority before preparing export',()=>{
  expect(()=>prepareAnalyticsCsv({},false)).toThrow('POLICY_DENIED');
 });
});
