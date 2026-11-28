// @vitest-environment jsdom
import {act} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,expect,it,vi} from 'vitest';
import {CloudComposer} from '../../src/components/CloudComposer';
import type {LocalWorkspace} from '../../src/core/knowledge/local-workspace';
import type {ComposerMode} from '../../src/core/ai/route-policy';
import type {CloudPreview} from '../../src/core/ai/cloud-workspace';

function harness(){
 const element=document.createElement('div');document.body.append(element);
 const root=createRoot(element),thread=crypto.randomUUID();
 const onActive=vi.fn(),onChanged=vi.fn(async()=>{});
 const prepareCloudAI=vi.fn(),cancelCloudAI=vi.fn(async()=>{});
 const workspace={cloudAIAvailable:true,cloudMediaAvailable:true,cloudAggregateAvailable:false,
  aiState:'unavailable',strictState:'STRICT_READY',chatAIIdle:true,prepareCloudAI,cancelCloudAI} as unknown as LocalWorkspace;
 const render=async(question:string,mode:ComposerMode='cloud-only')=>{
  await act(async()=>root.render(<CloudComposer workspace={workspace} thread={thread} revision={1}
   question={question} mode={mode} disabled={false} onActive={onActive} onChanged={onChanged}/>));
 };
 const close=async()=>{await act(async()=>root.unmount());element.remove();};
 const input=()=>element.querySelector<HTMLInputElement>('input[type="file"]')!;
 const confirm=()=>element.querySelector<HTMLInputElement>('input[type="checkbox"]');
 const review=()=>Array.from(element.querySelectorAll('button')).find(b=>b.textContent==='Open explicit online review')!;
 return {element,render,close,input,confirm,review,prepareCloudAI,cancelCloudAI,onActive};
}
Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
describe('cloud composer reconciliation',()=>{
 it('preserves unreviewed media while editing, and clears it on incompatible routing',async()=>{
  const h=harness();
  try{
   await h.render('Public question');
   const input=h.input();
   Object.defineProperty(input,'files',{configurable:true,value:[new File(['public'],'public.png',{type:'image/png'})]});
   await act(async()=>{input.dispatchEvent(new Event('change',{bubbles:true}));});
   expect(h.confirm()).not.toBeNull();
   await act(async()=>h.confirm()!.click());
   expect(h.confirm()?.checked).toBe(true);
   await h.render('Public question revised');
   expect(h.confirm()?.checked).toBe(true);
   await h.render('Public question revised','sanitize-cloud');
   expect(h.element.querySelector('input[type="file"]')).toBeNull();
   await h.render('Public question revised');
   expect(h.confirm()).toBeNull();
   expect(h.input().value).toBe('');
   expect(h.prepareCloudAI).not.toHaveBeenCalled();
  }finally{await h.close();}
 });
 it('drops late review results when the exact question changes',async()=>{
  const h=harness();
  let resolve!:(value:CloudPreview)=>void;
  h.prepareCloudAI.mockReturnValue(new Promise<CloudPreview>(r=>{resolve=r;}));
  try{
   await h.render('First public question');
   await act(async()=>h.review().click());
   expect(h.onActive).toHaveBeenCalledWith(true);
   await h.render('Edited public question');
   expect(h.cancelCloudAI).toHaveBeenCalledTimes(1);
   await act(async()=>resolve({kind:'redaction',value:{original:'First public question',question:'stale public rewrite',warning:'Review'}}));
   expect(h.element.querySelector('[aria-label="Public question review"]')).toBeNull();
   expect(h.onActive).toHaveBeenLastCalledWith(false);
  }finally{await h.close();}
 });
});
