import { describe,expect,it } from 'vitest';
import { importText } from '../../src/core/knowledge/text-import';
const encode=(value:string)=>new TextEncoder().encode(value);
describe('local text import',()=>{
 it('keeps markdown and JSON inert, handles BOM and normalized line breaks',async()=>{
  const result=await importText(encode('\uFEFF# Note\r\n<script>not executed</script>'),'text/markdown');
  expect(result.text).toContain('<script>');expect(result.text).not.toContain('\r');
  expect((await importText(encode('{"a":1}'),'application/json')).text).toBe('{"a":1}');
 });
 it('rejects bad encodings, malformed JSON, deep nesting and unsafe keys',async()=>{
  await expect(importText(Uint8Array.of(0xff),'text/plain')).rejects.toThrow('INVALID_INPUT');
  for(const value of ['{','{"__proto__":{}}','{"x":1e999}'])
   await expect(importText(encode(value),'application/json')).rejects.toThrow('INVALID_INPUT');
  await expect(importText(encode('['.repeat(17)+'0'+']'.repeat(17)),'application/json')).rejects.toThrow('QUOTA');
 });
});
