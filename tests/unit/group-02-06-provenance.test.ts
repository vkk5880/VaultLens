import {expect,it} from 'vitest';
import {captureValue} from '../../src/core/knowledge/capture';
import {normalizedSourceText} from '../../src/core/knowledge/provenance';
const profile='d4c4d89d-5664-4b54-9bac-3c2a62bf4280';
it('resolves only a verified parser revision and page',()=>{
 const row=captureValue(profile,{kind:'document',title:'Synthetic',tags:[],fields:{
  text:'one\n\ntwo',attachmentIds:[],parser:{version:2,originalPages:2,partial:false,pages:[{page:1,start:0,end:3},{page:2,start:5,end:8}]}
 }});
 expect(normalizedSourceText(row,{page:2,extractionVersion:2})).toBe('two');
 expect(normalizedSourceText(row,{page:2,extractionVersion:1})).toBeNull();
 expect(normalizedSourceText(row,{page:3,extractionVersion:2})).toBeNull();
});
