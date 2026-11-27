import {describe,it,expect} from 'vitest';
import {publicUrl} from '../../src/core/ai/public-web-tools';
import {groundedDisplay,byteSegment} from '../../src/core/ai/grounding';
describe('04.08 independent grounding gate',()=>{
 it.each(['http://example.org/','https://127.0.0.1/','https://localhost/','https://example.org/?secret=1','https://user:pass@example.org/','https://example.org/private/'])('rejects unsafe URL %s',value=>expect(publicUrl(value)).toBe(false));
 it('requires compliant display and valid source segments',()=>{
  const input={feature:'search',text:'Public fact',sources:[{url:'https://sqlite.org/about.html',title:'SQLite'}],segments:[{start:0,end:6,chunks:[0]}],searchWidget:'required-provider-widget'};
  expect(groundedDisplay(input,[],false)).toBeNull();
  expect(groundedDisplay({...input,segments:[{start:0,end:6,chunks:[9]}]},[],true)).toBeNull();
  expect(groundedDisplay({...input,searchWidget:undefined},[],true)).toBeNull();
  expect(groundedDisplay(input,[],true)?.channel).toBe('ephemeral-display-only');
 });
});

describe('provider grounding byte offsets',()=>{
 it('validates UTF-8 boundaries and exact text',()=>{
  expect(byteSegment('é猫',2,5,'猫')).toEqual({start:1,end:2});
  expect(byteSegment('é猫',1,5,'猫')).toBeNull();
  expect(byteSegment('é猫',2,5,'wrong')).toBeNull();
 });
});
