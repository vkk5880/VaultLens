import {useEffect,useState} from 'react';
import type {NormalRecord} from '../core/storage/schema';
import {threadSchema} from '../core/storage/schema';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';

export function LocalChat({record,workspace,onChanged}:{record:NormalRecord;workspace:LocalWorkspace;onChanged:()=>Promise<void>}){
 const {turns}=threadSchema.parse(record.payload.fields);
 const [draft,setDraft]=useState(''),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const id=record.metadata.id,revision=record.metadata.revision;
 useEffect(()=>{let active=true;void workspace.loadDraft(id,revision).then(t=>{if(active){setDraft(t??'');setReady(true);}}).catch(()=>{if(active)setStatus('Draft unavailable.');});return()=>{active=false;};},[workspace,id,revision]);
 const last=turns[turns.length-1];
 return <section aria-label="Local chat history">
  <h3>{record.payload.title}</h3><p>AI is not configured. You can save messages and drafts locally.</p>
  {turns.map(turn=><p key={turn.id}><strong>{turn.role}: </strong>{turn.text}</p>)}
  <label>Draft<textarea value={draft} onChange={e=>setDraft(e.target.value)} maxLength={32768} disabled={!ready||busy}/></label>
  <button type="button" disabled={!ready||busy} onClick={()=>{setBusy(true);void workspace.draft(id,revision,draft).then(()=>setStatus('Draft saved.')).catch(()=>setStatus('Draft not saved.')).finally(()=>setBusy(false));}}>Save draft</button>
  <button type="button" disabled={!ready||busy||!draft.trim()} onClick={()=>{setBusy(true);void workspace.addUserTurn(id,revision,draft,last?.id??null,last?.branchId??crypto.randomUUID()).then(()=>onChanged()).catch(()=>setStatus('Message not saved.')).finally(()=>setBusy(false));}}>Save message</button>
  <p role="status">{status}</p>
 </section>;
}
