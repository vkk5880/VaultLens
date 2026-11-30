import {act,createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,expect,it,vi} from 'vitest';
import {ChatControls,composerModes,preferLocal} from '../../src/components/ChatControls';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;
describe('workspace route intents',()=>{
 it('shows four distinct Firebase AI Logic product modes',()=>{
  expect(composerModes.map(x=>x.value)).toEqual(['auto','prefer-device','prefer-cloud','cloud-only']);
 });
 it('keeps auto and device preference local when ready',()=>{
  expect(preferLocal('auto',true)).toBe(true);expect(preferLocal('prefer-device',true)).toBe(true);
  expect(preferLocal('auto',false)).toBe(false);expect(preferLocal('cloud-only',true)).toBe(false);
 });

 it('only falls back from prefer-cloud when cloud is unavailable and the device is ready',()=>{
  expect(preferLocal('prefer-cloud',true,false)).toBe(true);
  expect(preferLocal('prefer-cloud',true,true)).toBe(false);
  expect(preferLocal('prefer-cloud',false,false)).toBe(false);
  expect(preferLocal('sanitize-cloud',true,false)).toBe(false);
  expect(preferLocal('cloud-only',true,false)).toBe(false);
 });
 it('disables cloud routing intent selection when cloud is unavailable or STRICT_PENDING',async()=>{
  const host=document.createElement('div');document.body.appendChild(host);
  const root=createRoot(host);
  try{
   await act(async()=>{
    root.render(createElement(ChatControls,{mode:'cloud-only',disabled:false,strictState:'STRICT_READY',cloudAvailable:false,onChange:vi.fn()}));
   });
   const select=host.querySelector('select')!;
   expect(select.value).toBe('auto');
   const cloudOptions=Array.from(select.options).filter(o=>o.value==='prefer-cloud'||o.value==='cloud-only');
   expect(cloudOptions.every(o=>o.disabled)).toBe(true);

   await act(async()=>{
    root.render(createElement(ChatControls,{mode:'prefer-cloud',disabled:false,strictState:'STRICT_PENDING',cloudAvailable:true,onChange:vi.fn()}));
   });
   expect(host.querySelector('select')!.disabled).toBe(true);
   expect(host.textContent).toContain('Device Only verification is pending');
  }finally{
   act(()=>root.unmount());host.remove();
  }
 });
});
