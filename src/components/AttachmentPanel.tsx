import {useEffect,useRef,useState} from 'react';
import type {NormalRecord} from '../core/storage/schema';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {TextMime} from '../core/knowledge/text-import';
import type {PdfPreview} from '../core/knowledge/pdf-import';
import {OptionalAttachmentPanel} from './OptionalAttachmentPanel';
import {CsvAttachmentPanel} from './CsvAttachmentPanel';

export function AttachmentPanel({workspace,record,onChanged}:{workspace:LocalWorkspace;record:NormalRecord;onChanged:()=>Promise<void>}){
 const {id,revision}=record.metadata,mime=record.payload.mime;
 const [file,setFile]=useState<File|null>(null),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const [text,setText]=useState<Awaited<ReturnType<LocalWorkspace['previewAttachmentText']>>|null>(null);
 const [pdf,setPdf]=useState<PdfPreview|null>(null),[start,setStart]=useState(1),[end,setEnd]=useState(1);
 const [prompt,setPrompt]=useState(''),[answer,setAnswer]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{
  setFile(null);setStatus('');setText(null);setPdf(null);setPrompt('');setAnswer('');
  return()=>{active.current?.abort();active.current=null;};
 },[workspace,id,revision]);
 async function work(task:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;
  const ctrl=new AbortController();active.current=ctrl;setBusy(true);setStatus('');
  try{await task(ctrl.signal);if(!ctrl.signal.aborted)setStatus('Local operation complete.');}
  catch{if(!ctrl.signal.aborted)setStatus('Operation unavailable, invalid or record changed.');}
  finally{if(active.current===ctrl){active.current=null;if(!ctrl.signal.aborted)setBusy(false);}}
 }
 if(!workspace.attachmentAvailable('original'))return <p>Attachment processing requires verified local runtime readiness.</p>;
 return <section aria-label="Document attachments">
  {!mime&&<><label>Select local file<input type="file" accept={".txt,.md,.json,.csv,.pdf,.jpg,.jpeg,.png"+(workspace.attachmentAvailable("office")?",.docx,.xlsx":"")+(workspace.attachmentAvailable("video")?",.mp4":"")} disabled={busy}
   onChange={e=>setFile(e.currentTarget.files?.[0]??null)}/></label>
   <button type="button" disabled={busy||!file} onClick={()=>void work(async signal=>{
    if(!file||!window.confirm('Store this original on this device?'))return;
    await workspace.attachOriginal(id,revision,file,signal);if(!signal.aborted)await onChanged();
   })}>Attach original</button></>}
  {mime&&['text/plain','text/markdown','application/json'].includes(mime)&&<>
   <button disabled={busy} onClick={()=>void work(async s=>{const p=await workspace.previewAttachmentText(id,revision,mime as TextMime,s);if(!s.aborted)setText(p);})}>Preview extracted text</button>
   {text&&<><pre>{text.text}</pre><button disabled={busy} onClick={()=>void work(async s=>{
    await workspace.confirmAttachmentText(id,revision,text,s);if(!s.aborted)await onChanged();
   })}>Confirm text import</button></>}
  </>}
  {mime==='application/pdf'&&<>
   <label>First page<input type="number" min="1" max="100" value={start} onChange={e=>setStart(Number(e.target.value))}/></label>
   <label>Last page<input type="number" min="1" max="100" value={end} onChange={e=>setEnd(Number(e.target.value))}/></label>
   <button disabled={busy||!workspace.attachmentAvailable('pdf')} onClick={()=>void work(async s=>{
    const p=await workspace.previewAttachmentPdf(id,revision,start,end,s);if(!s.aborted)setPdf(p);
   })}>Extract selected pages locally</button>
   {pdf&&<><p>{pdf.status}; missing pages: {pdf.missing.join(', ')||'none'}</p>
    {pdf.pages.map(p=><details key={p.page}><summary>Page {p.page}</summary><pre>{p.text}</pre></details>)}
    <button disabled={busy||pdf.status==='no-text'} onClick={()=>void work(async s=>{
     const partial=!pdf.partial||window.confirm('Accept the partial selection and missing pages?');if(!partial)return;
     await workspace.confirmAttachmentPdf(id,revision,pdf,partial,s);if(!s.aborted)await onChanged();
    })}>Confirm extracted pages</button></>}
  </>}
  {mime==='text/csv'&&<CsvAttachmentPanel workspace={workspace} id={id} revision={revision}/>}
  {(mime==='image/png'||mime==='image/jpeg')&&<>
   <p>Local image verified ({mime}). {workspace.attachmentAvailable('image')?'On-device image analysis available.':'On-device image model analysis requires verified multimodal Nano readiness.'}</p>
   <label>Local image question<input value={prompt} maxLength={4000} onChange={e=>{setPrompt(e.target.value);setAnswer('');}}/></label>
   <button disabled={busy||!workspace.attachmentAvailable('image')} onClick={()=>void work(async s=>{
    setAnswer('');const result=await workspace.analyzeAttachmentImage(id,revision,mime,prompt,s);
    if(!s.aborted)setAnswer(result.text);
   })}>Analyze image on device</button>{answer&&<pre>{answer}</pre>}
  </>}
  {mime&&<OptionalAttachmentPanel workspace={workspace} id={id} revision={revision} mime={mime} onChanged={onChanged}/>}
  {busy&&<button onClick={()=>{active.current?.abort();active.current=null;setBusy(false);setStatus('Cancelled.');}}>Cancel</button>}
  <p role="status">{status}</p>
 </section>;
}
