import {useEffect,useRef,useState} from 'react';
import type {Source} from '../core/contracts/domain';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
export function SourceViewer({workspace,thread,revision,turn,reference,label}:{workspace:LocalWorkspace;thread:string;revision:number;turn:string;reference:Source;label:string}){
 const controller=useRef<AbortController|null>(null);
 const [value,setValue]=useState<Awaited<ReturnType<LocalWorkspace['resolveChatSource']>>>(null);
 const [state,setState]=useState<'closed'|'loading'|'ready'|'unavailable'>('closed');
 useEffect(()=>()=>controller.current?.abort(),[workspace,thread,revision,turn,reference]);
 function close(){controller.current?.abort();controller.current=null;setValue(null);setState('closed');}
 async function open(){
  close();const lease=new AbortController();controller.current=lease;setState('loading');
  try{
   const result=await workspace.resolveChatSource(thread,revision,turn,reference,lease.signal);
   if(!lease.signal.aborted){setValue(result);setState(result?'ready':'unavailable');}
  }catch{if(!lease.signal.aborted)setState('unavailable');}
 }
 return <div>
  <button type="button" aria-expanded={state!=='closed'} onClick={()=>state==='closed'?void open():close()}>{label}</button>
  {state==='loading'&&<p role="status">Checking current source…</p>}
  {state==='unavailable'&&<p role="status">Source unavailable or changed.</p>}
  {state==='ready'&&value&&<section aria-label="Authorized source"><strong>{value.title}</strong>
   <p>Revision {value.revision}{value.page!==null?' · page '+value.page:''}{value.partial?' · shortened excerpt':''}</p>
   <p style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{value.text}</p>
  </section>}
 </div>;
}
