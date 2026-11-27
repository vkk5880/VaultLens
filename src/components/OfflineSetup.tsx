import {useEffect,useRef,useState} from 'react';
import {readShellStatus} from '../sw/readiness';
import {UpdateNotice} from './UpdateNotice';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
export function OfflineSetup({workspace}:{workspace:LocalWorkspace}){
 const [state,setState]=useState<'checking'|'missing'|'ready'|'pending'|'failed'|'setup'>('checking');
 const [running,setRunning]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{
  const controller=new AbortController();
  const refresh=()=>{void readShellStatus(controller.signal).then(async shell=>{
   if(controller.signal.aborted)return;
   try{
    const reg=await navigator.serviceWorker?.getRegistration();
    if(!controller.signal.aborted)setState(reg?.waiting||reg?.installing?'pending':shell.ready?'ready':reg?.active?'pending':'missing');
   }catch{if(!controller.signal.aborted)setState('missing');}
  });};
  refresh();navigator.serviceWorker?.addEventListener('controllerchange',refresh);
  window.addEventListener('pageshow',refresh);
  return()=>{controller.abort();active.current?.abort();navigator.serviceWorker?.removeEventListener('controllerchange',refresh);
   window.removeEventListener('pageshow',refresh);};
 },[workspace]);
 async function prepare(){
  if(active.current||!window.confirm('Temporarily allow downloads of VaultLens static application files from this origin? No records or prompts are sent. Device Only is restored afterward.'))return;
  const controller=new AbortController();active.current=controller;setRunning(true);setState('setup');
  try{await workspace.prepareOffline(true,controller.signal);if(!controller.signal.aborted)setState('pending');}
  catch{setState('failed');}
  finally{active.current=null;setRunning(false);}
 }
 return <section aria-label="Offline application setup">
  <p role="status">{state==='ready'?'Static offline shell is cached. Local AI readiness is not verified.':
   state==='setup'?'Preparing static files…':state==='pending'?'Shell installation pending. Save work, then close and reopen VaultLens.':
   state==='failed'?'Offline setup failed or was cancelled. Existing data is unchanged.':
   state==='checking'?'Checking local shell…':'Static offline shell is not prepared.'}</p>
  {(state==='missing'||state==='failed'||state==='ready')&&<button type="button" disabled={running} onClick={()=>void prepare()}>{state==='ready'?'Check and prepare offline update':'Prepare offline application'}</button>}
  {state==='pending'&&<UpdateNotice status="close-tabs"/>}
  {running&&<button type="button" onClick={()=>active.current?.abort()}>Cancel setup</button>}
 </section>;
}
