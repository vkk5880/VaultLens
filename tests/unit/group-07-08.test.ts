import {act,createElement} from 'react';
import {createRoot} from 'react-dom/client';
import {describe,expect,it,vi} from 'vitest';
import {executionTrace} from '../../src/core/ai/execution-trace';
import {ExecutionInspector} from '../../src/components/ExecutionInspector';
import type {LocalWorkspace} from '../../src/core/knowledge/local-workspace';

(globalThis as {IS_REACT_ACT_ENVIRONMENT?:boolean}).IS_REACT_ACT_ENVIRONMENT=true;

describe('execution inspector metadata',()=>{
 it('never promotes an unknown source into a requested source',()=>{
  expect(executionTrace({requested:'prefer-device',effective:'PREFER_ON_DEVICE',observed:'UNKNOWN',elapsedMs:null,synthesis:false}).observed).toBe('UNKNOWN');
 });
 it('does not display invalid elapsed or first-chunk time',()=>{
  const trace=executionTrace({requested:'auto',effective:null,observed:'UNKNOWN',firstChunkMs:-5,elapsedMs:Infinity,synthesis:false});
  expect(trace.elapsedMs).toBeNull();
  expect(trace.firstChunkMs).toBeNull();
 });
 it('renders sanitized revision-bound metadata and config status in ExecutionInspector',async()=>{
  const trace=executionTrace({
   requested:'device-only',
   effective:'ONLY_ON_DEVICE',
   observed:'ON_DEVICE',
   firstChunkMs:42,
   elapsedMs:180,
   synthesis:false,
   routeReason:'device-only-local',
   budgetStatus:'within-budget',
   redactionStatus:'none',
   outcomeStatus:'complete',
   attachmentRefs:['doc-1'],
  });
  const workspace={
   executionTrace:vi.fn(async()=>trace),
   routingStatus:vi.fn(async()=>({source:'defaults',cloud:false,search:false,urlContext:false,live:false,sync:false,fetchedAt:null,version:0,config:{emergency_local_only:false}})),
  } as unknown as LocalWorkspace;
  const host=document.createElement('div');document.body.appendChild(host);
  const root=createRoot(host);
  try{
   await act(async()=>{
    root.render(createElement(ExecutionInspector,{workspace,id:'thread-1',revision:3}));
    await Promise.resolve();
   });
   expect(host.textContent).toContain('42 ms');
   expect(host.textContent).toContain('180 ms');
   expect(host.textContent).toContain('device-only-local');
   expect(host.textContent).toContain('within-budget');
   expect(host.textContent).toContain('doc-1');
   expect(host.textContent).toContain('defaults (cloud disabled)');
  }finally{
   act(()=>root.unmount());host.remove();
  }
 });
});