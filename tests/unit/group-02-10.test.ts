import {expect,it} from 'vitest';
import {cosine,reciprocalRankFusion} from '../../src/core/knowledge/semantic';
import {factsAsOf} from '../../src/core/knowledge/temporal';
it('rejects invalid vectors',()=>expect(()=>cosine([NaN],[1])).toThrow());
it('does not rank denied candidates',()=>expect(()=>reciprocalRankFusion([['allowed','denied']],new Set(['allowed']))).toThrow('POLICY_DENIED'));
it('keeps conflicting facts rather than overwriting by recency',()=>{
 const facts=[{id:'a',subject:'x',predicate:'p',value:'1',from:'2025-01-01T00:00:00Z',recordedAt:'2025-01-01T00:00:00Z'},
 {id:'b',subject:'x',predicate:'p',value:'2',from:'2025-01-02T00:00:00Z',recordedAt:'2025-01-02T00:00:00Z'}];
 expect(factsAsOf(facts,'2025-01-03T00:00:00Z')[0]?.conflicting).toBe(true);
});
