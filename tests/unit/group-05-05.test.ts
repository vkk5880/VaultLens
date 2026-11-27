import {describe,it,expect} from 'vitest';
import {buildResult} from '../../src/core/tools/analytics-result';
import {prepareDataset} from '../../src/core/knowledge/dataset';
import {parseCsv} from '../../src/core/tools/csv-parser';
import {analyticsQuerySchema} from '../../src/core/tools/analytics-query';
const id='11111111-1111-4111-8111-111111111111';
const manifest=prepareDataset(parseCsv([new TextEncoder().encode('amount\n0.01\n0.02')]),{
 source:{id,profileId:'22222222-2222-4222-8222-222222222222',revision:1,policyVersion:1},hash:'a'.repeat(64),
 timezone:'UTC',confirmPartial:false,columns:[{type:'decimal',scale:2,unit:null,currency:'USD'}]}).manifest;
const query=analyticsQuerySchema.parse({version:1,datasetId:id,revision:1,filters:[],groups:[],
 aggregates:[{op:'avg',column:'c1'}],order:[]});
describe('exact aggregate result',()=>{
 it('uses sum and denominator, never floating point',()=>{
  expect(buildResult(manifest,query,[{a1:'0.03',a1_count:'2',filtered_count:'2'}],'2','1').rows[0]?.aggregates[0])
   .toEqual({value:'0.02',denominator:'2'});
 });
 it('rejects contradictory counts and floating point',()=>{
  expect(()=>buildResult(manifest,query,[{a1:0.03,a1_count:'2',filtered_count:'2'}],'2','1')).toThrow();
  expect(()=>buildResult(manifest,query,[{a1:'0.03',a1_count:'3',filtered_count:'2'}],'2','1')).toThrow();
 });
});
