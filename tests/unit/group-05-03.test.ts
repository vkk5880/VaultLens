import {describe,it,expect} from 'vitest';
import {zipSync,strToU8} from 'fflate';
import {extractOffice,excelDate} from '../../src/core/knowledge/office-import';
const check=()=>{};
const archive=(name:string,xml:string)=>zipSync({'[Content_Types].xml':strToU8('<Types/>'),[name]:strToU8(xml)},{level:0});
describe('Office local extraction',()=>{
 it('extracts inert document text',()=>expect(extractOffice(archive('word/document.xml','<w:document xmlns:w="urn:w"><w:p><w:t>Example</w:t></w:p></w:document>'),'docx',check)).toEqual({kind:'docx',text:'Example\n'}));
 it('rejects traversal, active documents and DTDs',()=>{
  for(const [name,xml] of [['../word/document.xml','<x/>'],['word/vbaProject.bin','x'],['word/document.xml','<!DOCTYPE x [<!ENTITY a "x">]><x>&a;</x>']] as const)
   expect(()=>extractOffice(archive(name,xml),'docx',check)).toThrow();
 });
});

describe('explicit workbook date systems',()=>{
 it('normalizes both epochs without locale guessing',()=>{
  expect(excelDate('1','1900',false)).toBe('1900-01-01');
  expect(excelDate('61','1900',false)).toBe('1900-03-01');
  expect(excelDate('0.5','1904',true)).toBe('1904-01-01T12:00:00.000Z');
 });
 it('rejects fictitious leap date and lossy fractional milliseconds',()=>{
  expect(()=>excelDate('60','1900',false)).toThrow();
  expect(()=>excelDate('1.5','1900',false)).toThrow();
  expect(()=>excelDate('1.00000000001','1904',true)).toThrow();
 });
});
