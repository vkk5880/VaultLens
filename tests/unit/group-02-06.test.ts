import {expect,it} from 'vitest';
import {searchIntent} from '../../src/core/knowledge/retrieval';
import {searchExactCorpus} from '../../src/core/knowledge/fallback-index';
import {captureValue} from '../../src/core/knowledge/capture';
const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
it('rejects raw SQL and caller profile overrides',()=>{
 expect(searchIntent.safeParse({sql:'SELECT *',profileId:profile}).success).toBe(false);
});
it('ranks only supplied eligible records',()=>{
 const allowed=captureValue(profile,{kind:'note',title:'needle',tags:[],fields:{text:'needle'}});
 const denied=captureValue(profile,{kind:'note',title:'needle needle needle',tags:[],fields:{text:'needle needle'}});
 const result=searchExactCorpus([allowed],'needle');
 expect(result.map(r=>r.id)).toEqual([allowed.metadata.id]);
 expect(result.some(r=>r.id===denied.metadata.id)).toBe(false);
});
