import {useState} from 'react';
import type {ConflictChoice,ConflictPreview} from '../core/sync/conflict-review';

export function SyncConflictReview({preview,onChoose}:{preview:ConflictPreview;onChoose(choice:ConflictChoice|null):void}){
 const [manual,setManual]=useState(false),[error,setError]=useState(false);
 return <section role="dialog" aria-label="Review encrypted sync conflict">
  <h3>Resolve encrypted conflict</h3>
  <p>Choose the current server revision, the conflicting revision, or a manually edited payload. A new revision is staged; nothing is automatically uploaded.</p>
  <label>Current server payload<textarea readOnly value={preview.current} rows={8}/></label>
  <label>Conflicting payload<textarea readOnly value={preview.other} rows={8}/></label>
  <button type="button" onClick={()=>onChoose({kind:'current'})}>Use current server revision</button>
  <button type="button" onClick={()=>onChoose({kind:'other'})}>Use conflicting revision</button>
  <button type="button" onClick={()=>setManual(value=>!value)}>Manual merge</button>
  {manual&&<form onSubmit={event=>{
   event.preventDefault();const data=new FormData(event.currentTarget);
   try{const payload:unknown=JSON.parse(String(data.get('payload')??''));onChoose({kind:'manual',payload});}
   catch{setError(true);}
  }}>
   <label>Merged record payload (JSON)<textarea name="payload" defaultValue={preview.other} rows={12} required maxLength={262144}/></label>
   {error&&<p role="alert">Enter valid JSON matching the record payload.</p>}
   <button>Stage merged revision</button>
  </form>}
  <button type="button" onClick={()=>onChoose(null)}>Cancel conflict review</button>
 </section>;
}
