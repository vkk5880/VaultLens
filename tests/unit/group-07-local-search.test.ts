import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {describe,expect,it} from 'vitest';
import {LocalSearchResults,matchesSearchRevision} from '../../src/components/LocalSearchResults';
import type {LocalSearchHit,LocalSearchView} from '../../src/components/LocalSearchResults';
import {captureValue} from '../../src/core/knowledge/capture';

describe('Group 07 local search view',()=>{
 const record=captureValue('c26bdc53-c845-4b7b-a386-b2de01df3df3',{kind:'note',title:'Test note',tags:[],fields:{text:'Example'}});
 const hit:LocalSearchHit={id:record.metadata.id,revision:1,policyVersion:record.metadata.policy.version,
  title:'Test note',text:'<img src="https://example.com/private">',score:1};
 it('refuses changed or missing revisions',()=>{
  expect(matchesSearchRevision(hit,record)).toBe(true);
  expect(matchesSearchRevision({...hit,revision:2},record)).toBe(false);
  expect(matchesSearchRevision({...hit,policyVersion:hit.policyVersion+1},record)).toBe(false);
  expect(matchesSearchRevision(hit,null)).toBe(false);
 });
 it('shows partial results and inert excerpts without external resources',()=>{
  const view:LocalSearchView={status:'partial',results:[hit],policyEpoch:1,snippetsTruncated:true,nextCursor:null,conflictingFacts:[],engine:'minisearch'};
  const doc=new DOMParser().parseFromString(renderToStaticMarkup(createElement(LocalSearchResults,{view,onOpen:()=>{}})),'text/html');
  expect(doc.querySelector('[role=status]')?.textContent).toContain('partial');
  expect(doc.body.textContent).toContain(hit.text);
  expect(doc.querySelector('img,[src],[href]')).toBeNull();
 });
});
