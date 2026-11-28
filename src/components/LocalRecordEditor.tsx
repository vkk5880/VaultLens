import {useEffect,useId,useState} from 'react';
import {SafeMarkdown} from './SafeMarkdown';
import type {NormalRecord} from '../core/storage/schema';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';

export function LocalRecordEditor({record,workspace,onChanged,lockEpoch=0}:{record:NormalRecord;workspace:LocalWorkspace;onChanged:()=>Promise<void>;lockEpoch?:number}){
 const fields=record.payload.fields as {text:string;parser?:unknown};
 const [title,setTitle]=useState(record.payload.title),[text,setText]=useState(fields.text),[tags,setTags]=useState(record.payload.tags.join(', '));
 const [busy,setBusy]=useState(false),[status,setStatus]=useState(''),[preview,setPreview]=useState(false);
 const contentId=useId();
 useEffect(()=>{setPreview(false);},[lockEpoch]);
 return <form onSubmit={e=>{e.preventDefault();if(busy)return;setBusy(true);
  void workspace.edit(record.metadata.id,record.metadata.revision,{title,tags:tags.split(',').map(t=>t.trim()).filter(Boolean),fields:{...fields,text}})
   .then(()=>onChanged()).catch(()=>setStatus('Could not save this revision.')).finally(()=>setBusy(false));
 }}>
  <label>Title<input value={title} onChange={e=>setTitle(e.target.value)} maxLength={256} required/></label>
  <label htmlFor={contentId}>Content</label><textarea id={contentId} value={text} onChange={e=>setText(e.target.value)} maxLength={131072} readOnly={!!fields.parser}/>
  {record.metadata.kind==='note'&&<>
   <button type="button" aria-expanded={preview} onClick={()=>setPreview(value=>!value)}>{preview?'Hide preview':'Preview Markdown'}</button>
   {preview&&<SafeMarkdown text={text} enhanced/>}
  </>}
  <label>Tags<input value={tags} onChange={e=>setTags(e.target.value)} maxLength={2048}/></label>
  <button disabled={busy}>Save revision</button><p role="status">{status}</p>
 </form>;
}
