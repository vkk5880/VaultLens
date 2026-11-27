import {useState} from 'react';
import type {MutationPreview} from '../core/tools/mutation-review';
export function MutationReview({preview,onConfirm,onCancel}:Readonly<{
 preview:MutationPreview;onConfirm:(id:string,digest:string)=>Promise<void>;onCancel:()=>void;
}>){
 const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
 return <section aria-label="Review proposed memory change">
  <p>{preview.action} · {preview.tier} · {preview.classification}</p>
  {preview.before&&<><h4>Before</h4><p>{preview.before.title}</p><pre>{preview.before.text}</pre></>}
  {preview.after&&<><h4>After</h4><p>{preview.after.title}</p><pre>{preview.after.text}</pre></>}
  {preview.action==='delete'&&<p>Deleting this record also invalidates dependent knowledge and cached copies.</p>}
  <button type="button" disabled={busy} onClick={()=>{setBusy(true);void onConfirm(preview.id,preview.digest).then(()=>setStatus('Change recorded.')).catch(()=>setStatus('Change not confirmed. Check its receipt before retrying.')).finally(()=>setBusy(false));}}>Confirm {preview.action}</button>
  <button type="button" disabled={busy} onClick={onCancel}>Cancel</button><p role="status">{status}</p>
 </section>;
}
