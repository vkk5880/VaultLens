import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {SafeMarkdown} from '../../src/components/SafeMarkdown';
import {parseSafeMarkdown} from '../../src/components/safe-content';

const render=(text:string)=>new DOMParser().parseFromString(renderToStaticMarkup(createElement(SafeMarkdown,{text})),'text/html');
describe('Group 07 conservative local Markdown preview',()=>{
 it('renders bounded semantic text structures',()=>{
  const doc=render('# Note\n\n- one\n- two\n\nA | B\n--- | ---\n1 | 2\n\n~~~js\nconst x = 1;\n~~~');
  expect(doc.querySelector('h3')?.textContent).toBe('Note');
  expect(doc.querySelectorAll('li')).toHaveLength(2);
  expect(doc.querySelectorAll('th')).toHaveLength(2);
  expect(doc.querySelector('td')?.textContent).toBe('1');
  expect(doc.querySelector('code')?.textContent).toBe('const x = 1;');
 });
 it('never creates active markup or resource requests from content',()=>{
  const attack='<img src="https://example.com/private" onerror="alert(1)">\n<script>alert(1)</script>\n[go](javascript:alert(1))\n![x](https://example.com/x)\n<svg><use href="https://example.com/x"/></svg>';
  const doc=render(attack);
  expect(doc.querySelector('img,script,iframe,svg,a,link,object,embed,video,audio,[src],[href],[onerror]')).toBeNull();
  expect(doc.body.textContent).toContain(attack);
 });
 it('keeps diagram and math source inert',()=>{
  const doc=render('~~~mermaid\ngraph TD; A-->B\n~~~\n\n$$x^2$$');
  expect(doc.querySelector('code')?.textContent).toContain('graph TD');
  expect(doc.body.textContent).toContain('$$x^2$$');
  expect(doc.querySelector('svg')).toBeNull();
 });
 it('rejects oversized content and bounds the line parser',()=>{
  expect(parseSafeMarkdown('a'.repeat(131073))).toBeNull();
  expect(parseSafeMarkdown('a\n'.repeat(5000))).toHaveLength(1);
  expect(render('a'.repeat(131073)).querySelector('[role=status]')?.textContent).toContain('limit');
 });
});
