import { useState } from 'react';
import type { FormEvent } from 'react';
import type { CaptureInput } from '../core/knowledge/capture';

type ManualKind='note'|'fact'|'contact'|'event'|'task'|'receipt'|'project'|'document';
const types:ManualKind[]=['note','fact','contact','event','task','receipt','project','document'];
export function KnowledgeCapture({onCapture}:{onCapture:(input:CaptureInput)=>Promise<void>}) {
 const [kind,setKind]=useState<ManualKind>('note'),[title,setTitle]=useState(''),[text,setText]=useState(''),[tags,setTags]=useState('');
 const [extras,setExtras]=useState<Record<string,string>>({});
 const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const extra=(name:string,label:string,type='text')=><label key={name}>{label}<input type={type} value={extras[name]??''}
  onChange={e=>setExtras(old=>({...old,[name]:e.target.value}))} maxLength={256} required disabled={busy}/></label>;
 async function submit(event:FormEvent<HTMLFormElement>) {
  event.preventDefault();if(busy)return;setBusy(true);setStatus('');
  try{
   let fields:unknown={text};
   if(kind==='fact')fields={text,subject:extras.subject,predicate:extras.predicate,value:extras.value};
   if(kind==='contact')fields={text,name:extras.name};
   if(kind==='event')fields={text,date:{date:extras.date,zone:Intl.DateTimeFormat().resolvedOptions().timeZone}};
   if(kind==='task')fields={text,done:false};
   if(kind==='receipt'){
    const raw=extras.minor??'';
    if(!/^-?\d+$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw new Error('INVALID_INPUT');
    fields={text,vendor:extras.vendor,total:{minor:Number(raw),currency:extras.currency?.trim().toUpperCase()}};
   }
   if(kind==='project')fields={text,status:extras.status};
   if(kind==='document')fields={text,attachmentIds:[]};
   await onCapture({kind,title,tags:tags.split(',').map(s=>s.trim()).filter(Boolean),fields});
   setTitle('');setText('');setTags('');setExtras({});setStatus('Saved locally');
  }catch{setStatus('Unable to save. Check the fields. Your draft is retained.');}
  finally{setBusy(false);}
 }
 return <form aria-label="Capture knowledge" onSubmit={submit}>
  <p>Normal records are stored locally without Vault encryption. File and secret capture require their separate verified paths.</p>
  <label>Record type<select value={kind} onChange={e=>{setKind(e.target.value as ManualKind);setExtras({});}} disabled={busy}>
   {types.map(k=><option key={k} value={k}>{k}</option>)}
  </select></label>
  <label>Title<input required maxLength={256} value={title} onChange={e=>setTitle(e.target.value)} disabled={busy}/></label>
  <label>{kind==='note'?'Note':'Content'}<textarea required maxLength={131072} value={text} onChange={e=>setText(e.target.value)} disabled={busy}/></label>
  {kind==='fact'&&<>{extra('subject','Subject')}{extra('predicate','Predicate')}{extra('value','Value')}</>}
  {kind==='contact'&&extra('name','Contact name')}
  {kind==='event'&&extra('date','Event date','date')}
  {kind==='receipt'&&<>{extra('vendor','Vendor')}{extra('minor','Total in minor currency units')}{extra('currency','ISO currency code')}</>}
  {kind==='project'&&extra('status','Project status')}
  <label>Tags (comma separated)<input maxLength={2048} value={tags} onChange={e=>setTags(e.target.value)} disabled={busy}/></label>
  <button disabled={busy} type="submit">Save {kind}</button><p role="status">{status}</p>
 </form>;
}
