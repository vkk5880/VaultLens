import {describe,it,expect} from 'vitest';
import {exactGroupOrder} from '../../src/core/tools/analytics-order';
import {prepareDataset} from '../../src/core/knowledge/dataset';
import {parseCsv} from '../../src/core/tools/csv-parser';
import {analyticsQuerySchema} from '../../src/core/tools/analytics-query';
const id='11111111-1111-4111-8111-111111111111';
const manifest=prepareDataset(parseCsv([new TextEncoder().encode('group,amount\nx,1')]),{
 source:{id,profileId:'22222222-2222-4222-8222-222222222222',revision:1,policyVersion:1},hash:'a'.repeat(64),timezone:'UTC',
 confirmPartial:false,columns:[{type:'string',scale:0,unit:null,currency:null},{type:'decimal',scale:2,unit:null,currency:'USD'}]}).manifest;
describe('exact average ordering',()=>{
 it('compares rational values before rounding, nulls last',()=>{
  const q=analyticsQuerySchema.parse({version:1,datasetId:id,revision:1,filters:[],groups:['c1'],aggregates:[{op:'avg',column:'c2'}],
   order:[{output:'a1',direction:'desc'}],limit:3});
  expect(exactGroupOrder([{c1:'a',a1:'2.00',a1_count:'3'},{c1:'b',a1:'1.00',a1_count:'1'},{c1:'c',a1:null,a1_count:'0'}],q,manifest).map(r=>r.c1)).toEqual(['b','a','c']);
 });
});
