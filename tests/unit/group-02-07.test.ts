import {expect,it} from 'vitest';
import {normalizeWithSpans,chunkText} from '../../src/core/knowledge/chunking';
import {canTransition} from '../../src/core/knowledge/ingestion';
import {extractionSchema} from '../../src/core/knowledge/extraction';
it('maps normalized Unicode to original UTF-16 spans',()=>{
 const result=normalizeWithSpans('e\u0301 😀');
 expect(result.text).toBe('é 😀');expect(result.spans[0]).toEqual({start:0,end:2});
});
it('creates overlapping immutable chunks',async()=>{
 const result=await chunkText('one two three four five','source:1',3,1);
 expect(result.map(c=>c.text)).toEqual(['one two three','three four five']);
});
it('never resurrects a cancelled job',()=>expect(canTransition('CANCELLED','READY')).toBe(false));
it('rejects model-created policy fields',()=>expect(extractionSchema.safeParse({egress:'APPROVED_CLOUD'}).success).toBe(false));
