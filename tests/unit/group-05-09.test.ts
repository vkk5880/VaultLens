import {describe,it,expect} from 'vitest';
import {prepareDataset} from '../../src/core/knowledge/dataset';
import {parseCsv} from '../../src/core/tools/csv-parser';
import {publicAggregateTool,translatePublicProposal,safePublicAggregate} from '../../src/core/tools/cloud-aggregate';
import {buildResult} from '../../src/core/tools/analytics-result';
const id='11111111-1111-4111-8111-111111111111';
const data=prepareDataset(parseCsv([new TextEncoder().encode('person,amount\na,1\nb,1\nc,1\nd,1\ne,1')]),{
 source:{id,profileId:'22222222-2222-4222-8222-222222222222',revision:1,policyVersion:1},hash:'a'.repeat(64),timezone:'UTC',
 confirmPartial:false,columns:[{type:'string',scale:0,unit:null,currency:null},{type:'decimal',scale:2,unit:null,currency:'USD'}]});
const columns=[{alias:'amount',column:'c2',type:'decimal',publicConfirmed:true}] as const;
const q=translatePublicProposal(data.manifest,columns,{column:'amount',operation:'sum'});
const result=buildResult(data.manifest,q,[{a1:'5.00',a1_count:'5',filtered_count:'5'}],'5','1');
describe('public aggregate suppression',()=>{
 it('uses aliases only and returns exact sanitized value',()=>{
  expect(JSON.stringify(publicAggregateTool(columns))).not.toContain('c2');
  expect(safePublicAggregate(data,q,result,'c1',5,true)).toEqual({value:'5.00',operation:'sum',currency:'USD',unit:null});
 });
 it('denies unknown or repeated contributors and small cells',()=>{
  expect(()=>safePublicAggregate(data,q,result,'c1',6,true)).toThrow('POLICY_DENIED');
  expect(()=>safePublicAggregate(data,q,result,'c1',5,false)).toThrow('POLICY_DENIED');
  const repeated={...data,rows:data.rows.map(r=>({...r,cells:['same',r.cells[1]!]}))};
  expect(()=>safePublicAggregate(repeated,q,result,'c1',5,true)).toThrow('POLICY_DENIED');
 });
 it('rejects extreme and grouped proposals',()=>expect(()=>translatePublicProposal(data.manifest,columns,{column:'amount',operation:'max'})).toThrow());
});
