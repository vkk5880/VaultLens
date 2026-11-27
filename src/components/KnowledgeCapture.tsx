import { useState } from 'react';
import type { FormEvent } from 'react';
import type { CaptureInput } from '../core/knowledge/capture';

export function KnowledgeCapture({onCapture}:{onCapture:(input:CaptureInput)=>Promise<void>}) {
 const [title,setTitle]=useState(''), [text,setText]=useState(''), [tags,setTags]=useState('');
 const [busy,setBusy]=useState(false), [status,setStatus]=useState('');
 async function submit(event:FormEvent<HTMLFormElement>) {
   event.preventDefault(); if(busy) return;
   setBusy(true); setStatus('');
   try {
     await onCapture({kind:'note',title,tags:tags.split(',').map(s=>s.trim()).filter(Boolean),fields:{text}});
     setTitle('');setText('');setTags('');setStatus('Saved locally');
   } catch {setStatus('Unable to save. Your draft is retained.');}
   finally {setBusy(false);}
 }
 return <form onSubmit={submit}>
   <p>Normal notes are stored locally without Vault encryption.</p>
   <label>Title<input required maxLength={256} value={title} onChange={e=>setTitle(e.target.value)} disabled={busy}/></label>
   <label>Note<textarea required maxLength={131072} value={text} onChange={e=>setText(e.target.value)} disabled={busy}/></label>
   <label>Tags (comma separated)<input maxLength={2048} value={tags} onChange={e=>setTags(e.target.value)} disabled={busy}/></label>
   <button disabled={busy} type="submit">Save note</button><p role="status">{status}</p>
 </form>;
}
