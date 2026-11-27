import {describe,it,expect} from 'vitest';
import {zipSync,strToU8} from 'fflate';
import {extractOffice} from '../../src/core/knowledge/office-import';
const check=()=>{};
const archive=(name:string,xml:string)=>zipSync({'[Content_Types].xml':strToU8('<Types/>'),[name]:strToU8(xml)},{level:0});
describe('Office local extraction',()=>{
 it('extracts inert document text',()=>expect(extractOffice(archive('word/document.xml','<w:document xmlns:w="urn:w"><w:p><w:t>Example</w:t></w:p></w:document>'),'docx',check)).toEqual({kind:'docx',text:'Example\n'}));
 it('rejects traversal, active documents and DTDs',()=>{
  for(const [name,xml] of [['../word/document.xml','<x/>'],['word/vbaProject.bin','x'],['word/document.xml','<!DOCTYPE x [<!ENTITY a "x">]><x>&a;</x>']] as const)
   expect(()=>extractOffice(archive(name,xml),'docx',check)).toThrow();
 });
});
