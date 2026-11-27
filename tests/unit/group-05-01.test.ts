import { describe,expect,it } from 'vitest';
import { inspectImage,imagePrompt } from '../../src/core/knowledge/attachment-policy';
function pngHeader(width:number,height:number){
 const bytes=new Uint8Array(45);bytes.set([137,80,78,71,13,10,26,10]);
 const view=new DataView(bytes.buffer);view.setUint32(8,13);bytes.set([73,72,68,82],12);
 view.setUint32(16,width);view.setUint32(20,height);return bytes;
}
describe('image header admission',()=>{
 it('rejects spoofed MIME and oversized dimensions before decode',()=>{
  expect(()=>inspectImage(pngHeader(10000,10000),'image/png','x.png')).toThrow('QUOTA');
  expect(()=>inspectImage(pngHeader(1,1),'image/jpeg','x.jpg')).toThrow('INVALID_INPUT');
 });
 it('rejects incomplete input and mismatched extension',()=>{
  expect(()=>inspectImage(pngHeader(1,1),'image/png','x.png')).toThrow();
  expect(()=>inspectImage(pngHeader(1,1),'image/png','x.webp')).toThrow();
 });
 it('uses explicit receipt description prompt only for empty input',()=>{
  expect(imagePrompt(' ')).toContain('receipt');expect(imagePrompt('Describe')).toBe('Describe');
 });
});
