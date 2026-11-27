import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {CloudPreview} from '../core/ai/cloud-workspace';
import type {ComposerMode} from '../core/ai/route-policy';
import {CloudReview} from './CloudReview';
import {RedactionReview} from './RedactionReview';

export function CloudComposer({workspace,thread,revision,question,disabled,onActive,onChanged}:{
 workspace:LocalWorkspace;thread:string;revision:number;question:string;disabled:boolean;
 onActive:(value:boolean)=>void;onChanged:()=>Promise<void>;
}){
 const [mode,setMode]=useState<ComposerMode>('cloud-only'),[preview,setPreview]=useState<CloudPreview|null>(null);
 const [approved,setApproved]=useState(false),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const [publicText,setPublicText]=useState(''),[partial,setPartial]=useState('');
 const controller=useRef<AbortController|null>(null);
 const generation=useRef(0);
 useEffect(()=>()=>{generation.current++;controller.current?.abort();workspace.cancelCloudAI();},[workspace]);
 function cancel(){
  generation.current++;controller.current?.abort();controller.current=null;workspace.cancelCloudAI();
  setPreview(null);setPartial('');setApproved(false);setPublicText('');setBusy(false);onActive(false);
 }
 async function prepare(){
  if(disabled||busy||!question.trim()||controller.current)return;
  const lease=new AbortController(),ticket=++generation.current;controller.current=lease;
  setBusy(true);onActive(true);setStatus('');
  try{
   const value=await workspace.prepareCloudAI(thread,revision,question,mode,lease.signal);
   if(ticket!==generation.current||lease.signal.aborted)return;
   setPreview(value);if(value.kind==='redaction')setPublicText(value.value.question);
  }catch{if(ticket===generation.current){cancel();setStatus('Cloud setup unavailable. Nothing was sent for inference.');}}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 async function reviewPublic(){
  const ticket=generation.current;setBusy(true);
  try{
   await workspace.editPublicQuestion(publicText);
   const value=await workspace.reviewPublicQuestion();
   if(ticket===generation.current)setPreview(value);
  }catch{if(ticket===generation.current)setStatus('Public question invalid or review expired.');}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 async function approve(id:string){
  const ticket=generation.current;setBusy(true);
  try{const ok=await workspace.approveCloudAI(id);if(ticket===generation.current){setApproved(ok);if(!ok)setStatus('Approval expired or was denied.');}}
  catch{if(ticket===generation.current)setStatus('Approval unavailable.');}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 async function send(id:string){
  const ticket=generation.current;setBusy(true);
  try{await workspace.sendCloudAI(id,value=>{if(ticket===generation.current)setPartial(old=>(old+value).slice(0,49152));});if(ticket===generation.current){cancel();setStatus('Response saved locally.');await onChanged();}}
  catch{if(ticket===generation.current){cancel();setStatus('Request did not complete. It may have reached the provider. Review again before retrying.');}}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 if(!workspace.cloudAIAvailable)return null;
 return <section aria-label="Optional reviewed cloud inference">
  <p>Cloud is optional. Only independently public information may leave this device. History and attachments are excluded.</p>
  {!preview&&<><label>Cloud mode<select value={mode} disabled={disabled||busy} onChange={e=>setMode(e.target.value as ComposerMode)}>
   <option value="cloud-only">Cloud only</option><option value="prefer-cloud">Prefer cloud</option>
   <option value="prefer-device">Prefer device (reviewed fallback)</option><option value="sanitize-cloud">Sanitize &amp; cloud</option>
  </select></label>
  <button type="button" disabled={disabled||busy||!question.trim()} onClick={()=>void prepare()}>Open explicit online review</button></>}
  {preview?.kind==='redaction'&&<RedactionReview original={preview.value.original} question={publicText}
   onEdit={setPublicText} onReview={()=>{if(!busy)void reviewPublic();}} onCancel={cancel}/>}
  {preview?.kind==='review'&&preview.prepareRequired&&<button type="button" disabled={busy} onClick={()=>{
   const ticket=generation.current;setBusy(true);void workspace.preparePreferredAI().then(()=>{
    if(ticket===generation.current)setPreview(old=>old?.kind==='review'?{...old,prepareRequired:false}:old);
   }).catch(()=>{if(ticket===generation.current)setStatus('Preferred model preparation unavailable. No inference sent.');}).finally(()=>{if(ticket===generation.current)setBusy(false);});
  }}>Prepare exact preferred-mode model</button>}
  {preview?.kind==='review'&&!preview.prepareRequired&&!approved&&<div aria-busy={busy}><CloudReview reviewId={preview.value.id}
   candidate={preview.value.candidate} durationMs={preview.value.expiresInMs} uses={preview.value.budget.uses}
   maxBytes={preview.value.budget.bytes} providerHandling={preview.providerHandling}
   onApprove={()=>{if(!busy)void approve(preview.value.id);}} onEdit={cancel} onCancel={cancel}/></div>}
  {preview?.kind==='review'&&approved&&<button type="button" disabled={busy} onClick={()=>void send(preview.value.id)}>Send approved request</button>}
  {(busy||preview)&&<button type="button" onClick={cancel}>Stop and return to device only</button>}
  {partial&&<section aria-label="Uncommitted cloud response"><p>Generating — not yet saved</p><pre>{partial}</pre></section>}
  <p role="status">{status}</p>
 </section>;
}
