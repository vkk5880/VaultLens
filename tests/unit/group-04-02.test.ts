import {describe,it,expect} from 'vitest';
import {z} from 'zod';
import {parseBoundedJson,validateStructured} from '../../src/core/ai/structured-output';
import {planSchema} from '../../src/core/ai/schemas';
describe('04.02 bounded structured output',()=>{
 it.each(['{"x":1,"x":2}','{"__proto__":1}','{"x":1e999}','```json {} ```','[[[[[[[[[0]]]]]]]]]'])('rejects %s',raw=>expect(()=>parseBoundedJson(raw)).toThrow());
 it('rejects unknown and model confirmation fields',()=>{
  expect(planSchema.safeParse({action:'tool',tool:'propose_delete',args:{handle:crypto.randomUUID(),expectedRevision:1,userConfirmed:true}}).success).toBe(false);
 });
 it('distinguishes refusal and truncation',()=>{
  const schema=z.object({x:z.number()}).strict();
  expect(validateStructured({text:'{"x":1}',finish:'STOP',blocked:false},schema)).toEqual({status:'valid',value:{x:1}});
  expect(validateStructured({text:'{}',finish:'MAX_TOKENS',blocked:false},schema).status).toBe('truncated');
  expect(validateStructured({text:'{}',finish:'STOP',blocked:true},schema).status).toBe('refused');
 });
});
