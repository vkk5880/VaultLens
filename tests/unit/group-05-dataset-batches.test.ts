import {describe,it,expect} from 'vitest';
import {parseCsv} from '../../src/core/tools/csv-parser';
import {prepareDataset} from '../../src/core/knowledge/dataset';
import {validateDataset,makeBatches,readBatches} from '../../src/core/knowledge/dataset-batches';
const source={id:'11111111-1111-4111-8111-111111111111',profileId:'22222222-2222-4222-8222-222222222222',revision:1,policyVersion:1};
const data=prepareDataset(parseCsv([new TextEncoder().encode('x\n1.00\n\n2.00')]),{source,hash:'a'.repeat(64),timezone:'UTC',
 columns:[{type:'decimal',scale:2,currency:'USD',unit:null}],confirmPartial:false});
describe('durable typed batches',()=>{
 it('revalidates typed cells and exact counts',()=>{
  expect(validateDataset({manifest:data.manifest,rows:readBatches(makeBatches(data.rows))})).toEqual(data);
 });
 it('rejects modified cells, missing rows and false null counts',()=>{
  expect(()=>validateDataset({...data,rows:[{row:2,cells:['1']},...data.rows.slice(1)]})).toThrow();
  expect(()=>validateDataset({...data,rows:data.rows.slice(1)})).toThrow();
  expect(()=>validateDataset({...data,manifest:{...data.manifest,nullCounts:[0]}})).toThrow();
 });
});
