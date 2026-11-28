import {act,createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,it,expect,vi} from 'vitest';
import {captureValue} from '../../src/core/knowledge/capture';
import {completedTurn} from '../../src/core/knowledge/notes';
import {normalRecord} from '../../src/core/storage/schema';
import type {Turn} from '../../src/core/storage/schema';
import {MarkdownEditor} from '../../src/components/MarkdownEditor';
import {SaveNote} from '../../src/components/SaveNote';
import {SourceViewer} from '../../src/components/SourceViewer';
import type {LocalWorkspace} from '../../src/core/knowledge/local-workspace';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;

describe('completed output note eligibility and editor lifecycle',()=>{
 it('accepts only committed assistant turns',()=>{
  const profile=crypto.randomUUID(),userId=crypto.randomUUID(),id=crypto.randomUUID(),branchId=crypto.randomUUID();
  const row=captureValue(profile,{kind:'chat',title:'Chat',tags:[],fields:{text:'Question\nAnswer',turns:[
   {id:userId,parentId:null,branchId,role:'user',text:'Question',status:'complete',evidence:[]},
   {id,parentId:userId,branchId,role:'assistant',text:'Answer',status:'complete',evidence:[]},
  ]}});
  expect(completedTurn(row,id)?.text).toBe('Answer');
  expect(completedTurn(row,userId)).toBeNull();
  expect(completedTurn(row,crypto.randomUUID())).toBeNull();
  const user=normalRecord.parse({...row,payload:{...row.payload,fields:{text:'Answer',turns:[{id,parentId:null,branchId,role:'user',text:'Answer',status:'complete',evidence:[]}]}}});
  expect(completedTurn(user,id)).toBeNull();
 });

 it('mounts CodeMirror when nonce is present and resets preview/editor state on sessionKey change',async()=>{
  const host=document.createElement('div');document.body.appendChild(host);
  const root=createRoot(host);
  try{
   await act(async()=>{
    root.render(createElement(MarkdownEditor,{value:'# Draft',onChange:vi.fn(),styleNonce:'test-nonce',sessionKey:1}));
   });
   expect(host.querySelector('.cm-editor')).not.toBeNull();
   const toggle=host.querySelector('button[aria-expanded]') as HTMLButtonElement;
   await act(async()=>{toggle.click();});
   expect(toggle.getAttribute('aria-expanded')).toBe('true');

   await act(async()=>{
    root.render(createElement(MarkdownEditor,{value:'',onChange:vi.fn(),styleNonce:'test-nonce',sessionKey:2}));
   });
   expect((host.querySelector('button[aria-expanded]') as HTMLButtonElement).getAttribute('aria-expanded')).toBe('false');
  }finally{
   act(()=>root.unmount());host.remove();
  }
 });

 it('clears SaveNote draft and SourceViewer preview on lockEpoch change',async()=>{
  const host=document.createElement('div');document.body.appendChild(host);
  const root=createRoot(host);
  const turn:Turn={id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),role:'assistant',text:'Saved **answer**',status:'complete',evidence:[]};
  const ref={id:crypto.randomUUID(),profileId:crypto.randomUUID(),revision:1,policyVersion:1};
  const workspace={
   markdownEditorNonce:'test-nonce',
   localLanguageAvailable:false,
   saveCompletedNote:vi.fn(),
   resolveChatSource:vi.fn(async()=>({title:'Doc',text:'Verbatim snippet',partial:false,page:1,revision:1})),
  } as unknown as LocalWorkspace;
  try{
   await act(async()=>{
    root.render(createElement('div',null,
     createElement(SaveNote,{workspace,thread:'t1',revision:1,turn,onSaved:vi.fn(async()=>{}),disabled:false,lockEpoch:0}),
     createElement(SourceViewer,{workspace,thread:'t1',revision:1,turn:turn.id,reference:ref,label:'Source 1',lockEpoch:0}),
    ));
   });
   const openSave=Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='Edit and save as note')!;
   const openSource=Array.from(host.querySelectorAll('button')).find(b=>b.textContent==='Source 1')!;
   await act(async()=>{openSave.click();openSource.click();await Promise.resolve();});
   expect(host.querySelector('form[aria-label="Save completed response"]')).not.toBeNull();
   expect(host.textContent).toContain('Verbatim snippet');

   await act(async()=>{
    root.render(createElement('div',null,
     createElement(SaveNote,{workspace,thread:'t1',revision:1,turn,onSaved:vi.fn(async()=>{}),disabled:false,lockEpoch:1}),
     createElement(SourceViewer,{workspace,thread:'t1',revision:1,turn:turn.id,reference:ref,label:'Source 1',lockEpoch:1}),
    ));
   });
   expect(host.querySelector('form[aria-label="Save completed response"]')).toBeNull();
   expect(host.textContent).not.toContain('Verbatim snippet');
  }finally{
   act(()=>root.unmount());host.remove();
  }
 });
});