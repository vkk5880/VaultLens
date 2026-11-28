import {describe,it,expect} from 'vitest';
import {z} from 'zod';
import {parseBoundedJson,validateStructured} from '../../src/core/ai/structured-output';
import {planSchema} from '../../src/core/ai/schemas';
describe('04.02 bounded structured output',()=>{
 it.each(['{"x":1,"x":2}','{"__proto__":1}','{"x":1e999}','{"x":9007199254740993}','{"x":1e-999}','```json {} ```','[[[[[[[[[0]]]]]]]]]'])('rejects %s',raw=>expect(()=>parseBoundedJson(raw)).toThrow());
 it('rejects unknown and model confirmation fields',()=>{
  expect(planSchema.safeParse({action:'tool',tool:'propose_delete',args:{handle:crypto.randomUUID(),expectedRevision:1,userConfirmed:true}}).success).toBe(false);
 });
 it('validates exact enum output and representable numbers',()=>{
  const schema=z.enum(['chat','research']);
  expect(validateStructured({text:'chat',finish:'STOP',blocked:false},schema,'enum')).toEqual({status:'valid',value:'chat'});
  expect(validateStructured({text:'chat or research',finish:'STOP',blocked:false},schema,'enum').status).toBe('invalid');
  expect(parseBoundedJson('{"a":0e-999,"b":1.25,"c":9007199254740991}')).toEqual({a:0,b:1.25,c:9007199254740991});
 });
 it('distinguishes refusal and truncation',()=>{
  const schema=z.object({x:z.number()}).strict();
  expect(validateStructured({text:'{"x":1}',finish:'STOP',blocked:false},schema)).toEqual({status:'valid',value:{x:1}});
  expect(validateStructured({text:'{}',finish:'MAX_TOKENS',blocked:false},schema).status).toBe('truncated');
  expect(validateStructured({text:'{}',finish:'STOP',blocked:true},schema).status).toBe('refused');
 });
});
