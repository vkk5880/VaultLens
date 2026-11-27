import {describe,it,expect} from 'vitest';
import {calculate} from '../../src/core/tools/query-builder';
import {normalizeTool} from '../../src/core/tools/registry';
import {toolArguments} from '../../src/core/ai/schemas';
describe('04.04 tool contracts',()=>{
 it('normalizes known aliases, denies arbitrary execution',()=>{
  expect(normalizeTool('save_memory')).toBe('propose_save');
  expect(normalizeTool('eval')).toBeNull();
  expect(normalizeTool('__proto__')).toBeNull();
 });
 it('uses decimal arithmetic and rejects division by zero',()=>{
  expect(calculate({left:0.1,right:0.2,operator:'add'})).toEqual({decimal:'0.3',rounded:false});
  expect(calculate({left:1,right:3,operator:'divide'})).toEqual({decimal:'0.333333333333',rounded:true});
  expect(()=>calculate({left:1,right:0,operator:'divide'})).toThrow();
 });
 it('bounds tool inputs',()=>{
  expect(toolArguments.search_memory.safeParse({query:'x',limit:21}).success).toBe(false);
  expect(toolArguments.get_record.safeParse({handle:crypto.randomUUID(),fields:['secret']}).success).toBe(false);
 });
});
