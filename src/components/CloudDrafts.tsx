import {useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
export function CloudDrafts({workspace,thread,revision,turns,disabled,onDeferred}:{workspace:LocalWorkspace;thread:string;revision:number;turns:readonly string[];disabled:boolean;onDeferred:()=>void}){
 const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
 async function work(action:()=>Promise<void>){if(busy||disabled)return;setBusy(true);try{await action();}catch{setStatus('Review intent unavailable or changed.');}finally{setBusy(false);}}
 return <section aria-label="Deferred cloud review">
  <p>Deferred intents remain local. Reconnection never sends a request.</p>
  <button type="button" disabled={busy||disabled||!turns.length} onClick={()=>{if(window.confirm('Replace the saved draft with a review intent referencing recent saved turns?'))void work(async()=>{await workspace.deferCloudReview(thread,revision,'sanitize-cloud',turns.slice(-8));onDeferred();setStatus('Review intent saved locally.');});}}>Defer public review</button>
  <button type="button" disabled={busy||disabled} onClick={()=>void work(async()=>{const intent=await workspace.loadCloudReview(thread,revision);setStatus(intent?'Review intent exists. Write a new public question and open explicit review.':'No deferred review.');})}>Inspect deferred review</button>
  <button type="button" disabled={busy||disabled} onClick={()=>void work(async()=>{await workspace.clearCloudReview(thread,revision);setStatus('Deferred review removed.');})}>Discard deferred review</button>
  <p role="status">{status}</p>
 </section>;
}
