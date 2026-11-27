import {describe,it,expect} from 'vitest';
import {pdfResult,pdfSelection} from '../../src/core/knowledge/pdf-import';
describe('PDF preview validation',()=>{
 const base={hash:'a'.repeat(64),parserVersion:1,originalPages:2,pages:[{page:1,text:'a'},{page:2,text:'b'}],missing:[],partial:false,status:'text'};
 it('accepts complete ordered page provenance',()=>expect(pdfResult.safeParse(base).success).toBe(true));
 it('denies inconsistent partial flags and duplicate pages',()=>{
  expect(pdfResult.safeParse({...base,pages:[{page:1,text:'a'}]}).success).toBe(false);
  expect(pdfResult.safeParse({...base,pages:[{page:1,text:'a'},{page:1,text:'b'}]}).success).toBe(false);
  expect(pdfSelection.safeParse({start:4,end:2}).success).toBe(false);
 });
});
