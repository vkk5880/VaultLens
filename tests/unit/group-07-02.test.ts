import {describe,expect,it} from 'vitest';
import {appendChatPreview,CHAT_RESPONSE_BYTES} from '../../src/core/contracts/runtime';
import {safeInline,parseSafeMarkdown} from '../../src/core/policy/safe-content';
describe('Group 07 content policy',()=>{
 it('supports bounded inert inline formatting',()=>{
  expect(safeInline('**strong** and *emphasis*')).toEqual([{kind:'strong',text:'strong'},{kind:'text',text:' and '},{kind:'emphasis',text:'emphasis'}]);
 });
 it('keeps active markup and link syntax literal',()=>{
  for(const text of ['[x](javascript:alert(1))','<svg onload=alert(1)>','![x](https://example.com/private)'])
   expect(safeInline(text)).toEqual([{kind:'text',text}]);
  expect(parseSafeMarkdown('~~~mermaid\n%%{init: {}}%%\n~~~')).toEqual([{kind:'code',text:'%%{init: {}}%%'}]);
 });
});

it('bounds streaming previews by UTF-8 bytes without splitting a chunk',()=>{
 const full='😀'.repeat(CHAT_RESPONSE_BYTES/4);
 expect(appendChatPreview('',full)).toBe(full);
 expect(appendChatPreview(full,'a')).toBe(full);
 expect(appendChatPreview('abc','😀')).toBe('abc😀');
});
