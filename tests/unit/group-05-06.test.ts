import { describe, expect, it } from 'vitest';
import { prepareDataset } from '../../src/core/knowledge/dataset';
import { parseCsv } from '../../src/core/tools/csv-parser';
import { compileAnalytics } from '../../src/core/tools/analytics-query';
const id='11111111-1111-4111-8111-111111111111',profileId='22222222-2222-4222-8222-222222222222';
const manifest=prepareDataset(parseCsv([new TextEncoder().encode('id,amount\n001,0.10\n002,0.20')]),{
 source:{id,profileId,revision:1,policyVersion:1},hash:'a'.repeat(64),timezone:'UTC',confirmPartial:false,
 columns:[{type:'string',scale:0,unit:null,currency:null},{type:'decimal',scale:2,unit:null,currency:'USD'}]}).manifest;
const query={version:1,datasetId:id,revision:1,filters:[],groups:[],aggregates:[{op:'sum',column:'c2'}],order:[]};
describe('typed analytics',()=>{
 it('binds hostile values and keeps identifiers fixed',()=>{
  const payload="' OR 1=1 --";
  const compiled=compileAnalytics({...query,filters:[{column:'c1',op:'eq',value:payload}]},manifest);
  expect(compiled.params).toEqual([payload]);expect(compiled.sql).not.toContain(payload);
 });
 it('uses exact sum and denominator for averages',()=>{
  const compiled=compileAnalytics({...query,aggregates:[{op:'avg',column:'c2'}]},manifest);
  expect(compiled.sql).toContain('SUM("c2")');expect(compiled.sql).toContain('COUNT("c2")');
 });
 it('rejects stale revisions, extra keys and unsupported input',()=>{
  for(const input of [{...query,revision:2},{...query,sql:'COPY'},{...query,filters:[{column:'c1',op:'in',values:[]}]},
    {...query,aggregates:[{op:'sum',column:'c1'}]}])expect(()=>compileAnalytics(input,manifest)).toThrow();
 });
});
