import {useEffect,useRef,useState} from 'react';
import {readShellStatus,readWaitingUpdateStatus} from '../sw/readiness';
import type {UpdateStatus} from '../sw/update-coordinator';
import {UpdateNotice} from './UpdateNotice';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
export function OfflineSetup({workspace}:{workspace:LocalWorkspace}){
 const [state,setState]=useState<'checking'|'missing'|'ready'|'pending'|'failed'|'setup'>('checking');
 const [running,setRunning]=useState(false);
 const [update,setUpdate]=useState<UpdateStatus|null>(null);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{
  const controller=new AbortController();
  let checking=false;
  const refresh=async(full:boolean)=>{
   if(checking||active.current||controller.signal.aborted)return;
   checking=true;
   try{
    const reg=await navigator.serviceWorker?.getRegistration();
    if(controller.signal.aborted||active.current)return;
    if(reg?.waiting){
     setState('pending');
     const status=await readWaitingUpdateStatus(reg,await workspace.updateReport(),controller.signal);
     if(!controller.signal.aborted&&!active.current)setUpdate(status);
    }else{
     setUpdate(null);
     if(reg?.installing){setState('pending');return;}
     if(full){
      const shell=await readShellStatus(controller.signal);
      if(!controller.signal.aborted&&!active.current)setState(shell.ready?'ready':reg?.active?'pending':'missing');
     }
    }
   }catch{if(!controller.signal.aborted&&!active.current)setUpdate('blocked-contexts');}
   finally{checking=false;}
  };
  const recheck=()=>void refresh(true);
  recheck();navigator.serviceWorker?.addEventListener('controllerchange',recheck);
  window.addEventListener('pageshow',recheck);
  const timer=setInterval(()=>void refresh(false),4000);
  return()=>{controller.abort();active.current?.abort();clearInterval(timer);navigator.serviceWorker?.removeEventListener('controllerchange',recheck);
   window.removeEventListener('pageshow',recheck);};
 },[workspace]);
 async function prepare(){
  if(active.current||!window.confirm('Temporarily allow downloads of VaultLens static application files from this origin? No records or prompts are sent. Device Only is restored afterward.'))return;
  const controller=new AbortController();active.current=controller;setRunning(true);setUpdate(null);setState('setup');
  try{await workspace.prepareOffline(true,controller.signal);if(!controller.signal.aborted)setState('pending');}
  catch{setState('failed');}
  finally{active.current=null;setRunning(false);}
 }
 return <section aria-label="Offline application setup">
  <p role="status">{state==='ready'?'Static offline shell is cached. Local AI readiness is not verified.':
   state==='setup'?'Preparing static files…':state==='pending'?'Shell installation pending. Finish active work before closing or reopening VaultLens.':
   state==='failed'?'Offline setup failed or was cancelled. Existing data is unchanged.':
   state==='checking'?'Checking local shell…':'Static offline shell is not prepared.'}</p>
  {(state==='missing'||state==='failed'||state==='ready')&&<button type="button" disabled={running} onClick={()=>void prepare()}>{state==='ready'?'Check and prepare offline update':'Prepare offline application'}</button>}
  {state==='pending'&&update&&<UpdateNotice status={update}/>}
  {running&&<button type="button" onClick={()=>active.current?.abort()}>Cancel setup</button>}
 </section>;
}
