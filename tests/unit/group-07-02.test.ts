import {act,createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,expect,it} from 'vitest';
import {SafeMarkdown} from '../../src/components/SafeMarkdown';
import {appendChatPreview,CHAT_RESPONSE_BYTES} from '../../src/core/contracts/runtime';
import {safeInline,parseSafeMarkdown,canUseStreamdown,isSafeMathSource,isSafeMermaidSource} from '../../src/core/policy/safe-content';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
describe('Group 07 content policy',()=>{
 it('supports bounded inert inline formatting',()=>{
  expect(safeInline('**strong** and *emphasis*')).toEqual([{kind:'strong',text:'strong'},{kind:'text',text:' and '},{kind:'emphasis',text:'emphasis'}]);
 });
 it('keeps active markup and link syntax literal',()=>{
  for(const text of ['[x](javascript:alert(1))','<svg onload=alert(1)>','![x](https://example.com/private)'])
   expect(safeInline(text)).toEqual([{kind:'text',text}]);
  expect(parseSafeMarkdown('~~~mermaid\n%%{init: {}}%%\n~~~')).toEqual([{kind:'code',text:'%%{init: {}}%%'}]);
 });
 it('forces literal fallback for raw HTML, unsafe schemes, remote links, Mermaid directives, and KaTeX macros',()=>{
  expect(canUseStreamdown('# Clean heading\n\n- item 1\n- item 2')).toBe(true);
  expect(canUseStreamdown('<img src="https://evil.test/x" onerror="alert(1)">')).toBe(false);
  expect(canUseStreamdown('![leak](https://evil.test/p.png)')).toBe(false);
  expect(canUseStreamdown('[click](javascript:alert(1))')).toBe(false);
  expect(canUseStreamdown('```mermaid\n%%{init: {"theme": "dark"}}%%\ngraph TD; A-->B\n```')).toBe(false);
  expect(canUseStreamdown('$$\\href{javascript:alert(1)}{x}$$')).toBe(false);
  expect(isSafeMermaidSource('graph TD\nA --> B')).toBe(true);
  expect(isSafeMermaidSource('%%{init:{}}%%\ngraph TD\nA-->B')).toBe(false);
  expect(isSafeMermaidSource('click A "https://evil.test"')).toBe(false);
  expect(isSafeMathSource('x^2 + y^2 = z^2')).toBe(true);
  expect(isSafeMathSource('\\htmlClass{x}{y}')).toBe(false);
 });
});

it('renders enhanced SafeMarkdown cleanly for safe Markdown and falls back literally for unsafe payloads',async()=>{
 const host=document.createElement('div');
 document.body.appendChild(host);
 const root=createRoot(host);
 try{
  await act(async()=>{
   root.render(createElement(SafeMarkdown,{text:'# Heading\n\n**bold** list:\n- item 1',enhanced:true}));
   await new Promise(resolve=>setTimeout(resolve,50));
  });
  expect(host.querySelector('[aria-label="Markdown preview"]')?.textContent).toContain('Heading');
  expect(host.querySelector('script,a,img,iframe')).toBeNull();

  await act(async()=>{
   root.render(createElement(SafeMarkdown,{text:'<img src="https://evil.test/x" onerror="alert(1)">\n![leak](https://evil.test/y.png)',enhanced:true}));
   await new Promise(resolve=>setTimeout(resolve,20));
  });
  expect(host.querySelector('img,script,a')).toBeNull();
  expect(host.textContent).toContain('<img src="https://evil.test/x" onerror="alert(1)">');
 }finally{
  act(()=>root.unmount());
  host.remove();
 }
});

it('bounds streaming previews by UTF-8 bytes without splitting a chunk',()=>{
 const full='😀'.repeat(CHAT_RESPONSE_BYTES/4);
 expect(appendChatPreview('',full)).toBe(full);
 expect(appendChatPreview(full,'a')).toBe(full);
 expect(appendChatPreview('abc','😀')).toBe('abc😀');
});
