import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
export function VoiceControls({workspace,id,revision,lastResponse,disabled,onTranscript}:{workspace:LocalWorkspace;id:string;revision:number;lastResponse:string|undefined;disabled:boolean;onTranscript:(text:string)=>void}){
 const [status,setStatus]=useState(''),[busy,setBusy]=useState(false);const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[workspace,id,revision]);
 function stop(){active.current?.abort();active.current=null;setBusy(false);setStatus('Stopped.');}
 useEffect(()=>{if(disabled){active.current?.abort();active.current=null;setBusy(false);}},[disabled]);
 async function run(kind:'dictate'|'read'){
  if(disabled||active.current||!workspace.localSpeechAvailable)return;
  const lease=new AbortController();active.current=lease;setBusy(true);setStatus(kind==='dictate'?'Listening locally…':'Reading locally…');
  try{
   if(kind==='dictate'){const text=await workspace.dictateDraft(id,revision,'en-US',lease.signal);if(!lease.signal.aborted)onTranscript(text);}
   else if(lastResponse)await workspace.readResponse(id,revision,lastResponse,'en-US',lease.signal);
   if(!lease.signal.aborted)setStatus('Finished locally.');
  }catch{if(!lease.signal.aborted)setStatus('Local speech unavailable or interrupted. Typed input preserved.');}
  finally{if(active.current===lease){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Local voice controls"><button type="button" disabled={disabled||busy||!workspace.localSpeechAvailable} onClick={()=>void run('dictate')}>Dictate locally</button>
 <button type="button" disabled={disabled||busy||!lastResponse||!workspace.localSpeechAvailable} onClick={()=>void run('read')}>Read latest response locally</button>
 {busy&&<button type="button" onClick={stop}>Stop voice</button>}
 {!workspace.localSpeechAvailable&&<p>Local speech disabled until browser, locale and offline processing are verified.</p>}
 <p role="status">{status}</p></section>;
}
