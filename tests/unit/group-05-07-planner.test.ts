import {describe,it,expect} from 'vitest';
import {prepareDataset} from '../../src/core/knowledge/dataset';
import {parseCsv} from '../../src/core/tools/csv-parser';
import {analyticsPrompt,parseAnalyticsPlan} from '../../src/core/ai/analytics-planner';
const id='11111111-1111-4111-8111-111111111111',profileId='22222222-2222-4222-8222-222222222222';
const manifest=prepareDataset(parseCsv([new TextEncoder().encode('id,amount\nPRIVATE_ROW,1.00')]),{source:{id,profileId,revision:1,policyVersion:1},hash:'a'.repeat(64),timezone:'UTC',confirmPartial:false,columns:[{type:'string',scale:0,unit:null,currency:null},{type:'decimal',scale:2,unit:null,currency:null}]}).manifest;
const body={filters:[],groups:[],aggregates:[{op:'sum',column:'c2'}],order:[],limit:10};
const response=(value:unknown)=>({text:JSON.stringify(value),observed:'ON_DEVICE' as const,blocked:false,finish:'STOP' as const,elapsedMs:1});
describe('selected local analytics planning',()=>{
 it('sends metadata only and binds source identity in the host',()=>{
  const prompt=analyticsPrompt(manifest,'Total?');expect(prompt).not.toContain('PRIVATE_ROW');expect(prompt).not.toContain(id);
  expect(parseAnalyticsPlan(response(body),manifest)).toMatchObject({datasetId:id,revision:1,aggregates:body.aggregates});
 });
 it('rejects cloud observation, SQL and spoofed dataset identity',()=>{
  expect(()=>parseAnalyticsPlan({...response(body),observed:'IN_CLOUD'},manifest)).toThrow();
  expect(()=>parseAnalyticsPlan(response({...body,sql:'SELECT *'}),manifest)).toThrow();
  expect(()=>parseAnalyticsPlan(response({...body,datasetId:id}),manifest)).toThrow();
  expect(()=>parseAnalyticsPlan(response({...body,aggregates:[{op:'sum',column:'c99'}]}),manifest)).toThrow();
 });
});
