import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {LanguageAction} from '../core/tools/local-language';
export function LocalDraftActions({workspace,id,revision,text,disabled,onApply}:{workspace:LocalWorkspace;id:string;revision:number;text:string;disabled:boolean;onApply:(text:string)=>void}){
 const [result,setResult]=useState<string|null>(null),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{active.current?.abort();active.current=null;setBusy(false);setResult(null);},[workspace,id,revision,text,disabled]);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run(action:LanguageAction){if(disabled||busy||!workspace.localLanguageAvailable)return;const lease=new AbortController();active.current=lease;setBusy(true);setResult(null);
  try{const output=await workspace.languageDraft(id,revision,action,text,lease.signal);if(!lease.signal.aborted){setResult(output);setStatus('Review before applying.');}}
  catch{if(!lease.signal.aborted)setStatus('Local language tool unavailable. Original draft retained.');}
  finally{if(active.current===lease){active.current=null;setBusy(false);}}
 }
 return <section aria-label="Local draft actions"><button type="button" disabled={disabled||busy||!workspace.localLanguageAvailable||!text.trim()} onClick={()=>void run({kind:'summarize'})}>Summarize draft locally</button>
 {!workspace.localLanguageAvailable&&<p>Local language tools disabled until independently verified.</p>}
 {result!==null&&<><pre style={{whiteSpace:'pre-wrap'}}>{result}</pre><button type="button" disabled={disabled} onClick={()=>{onApply(result);setResult(null);}}>Apply reviewed draft</button><button type="button" onClick={()=>setResult(null)}>Discard</button></>}
 <p role="status">{status}</p></section>;
}
