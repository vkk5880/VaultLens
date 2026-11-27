import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import {WorkbookDatasetPanel} from './WorkbookDatasetPanel';
import type {OfficePreview} from '../core/knowledge/optional-attachment';
type Media=Awaited<ReturnType<LocalWorkspace['previewOptionalMedia']>>;
export function OptionalAttachmentPanel({workspace,id,revision,mime,onChanged}:{workspace:LocalWorkspace;id:string;revision:number;mime:string;onChanged:()=>Promise<void>}){
 const office=mime.endsWith('wordprocessingml.document')?'docx':mime.endsWith('spreadsheetml.sheet')?'xlsx':null;
 const feature=office?'office':mime==='video/mp4'?'video':mime==='image/png'||mime==='image/jpeg'?'ocr':null;
 const [preview,setPreview]=useState<OfficePreview|Media|null>(null),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[]);
 async function run(task:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setStatus('');
  try{await task(c.signal);}catch{if(!c.signal.aborted)setStatus('Local optional processing denied, unavailable or invalid.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 if(!feature||!workspace.attachmentAvailable(feature))return null;
 return <section aria-label="Optional local attachment processing">
  <button disabled={busy} onClick={()=>void run(async signal=>{
   setPreview(null);const value=office?await workspace.previewOffice(id,revision,office,signal):await workspace.previewOptionalMedia(id,revision,mime as 'image/png'|'image/jpeg'|'video/mp4',signal);
   if(!signal.aborted)setPreview(value);
  })}>{office?'Inspect Office document':feature==='ocr'?'Extract text locally (OCR)':'Sample video locally'}</button>
  {preview&&(preview.kind==='docx'||preview.kind==='ocr')&&<><pre>{preview.text}</pre>{preview.kind==='ocr'&&<p>Uncertain OCR; confidence {preview.confidence.toFixed(1)}%. Check every line.</p>}
   <button disabled={busy} onClick={()=>void run(async signal=>{if(!window.confirm('Confirm this extracted text for local indexing?'))return;await workspace.confirmOptionalAttachment(id,revision,preview,signal);if(!signal.aborted)await onChanged();})}>Confirm extracted text</button></>}
  {preview?.kind==='xlsx'&&<><p>Workbook date system: {preview.dateSystem}. Formulas are not executed.</p>{preview.sheets.map(sheet=><details key={sheet.name}><summary>{sheet.name} — {sheet.cells.length} cells</summary><table><thead><tr><th>Row</th><th>Column</th><th>Value</th><th>Kind</th></tr></thead><tbody>{sheet.cells.slice(0,100).map(c=><tr key={c.row+':'+c.column}><td>{c.row}</td><td>{c.column}</td><td>{c.value?.slice(0,512)??'Missing'}</td><td>{c.kind}</td></tr>)}</tbody></table></details>)}</>}
  {preview?.kind==='xlsx'&&<WorkbookDatasetPanel workspace={workspace} id={id} revision={revision} workbook={preview}/>}
  {preview?.kind==='video'&&<><p>Partial samples only, no audio. Duration {preview.duration.toFixed(1)} s.</p>{preview.frames.map(frame=><p key={frame.timestamp}>Frame at {frame.timestamp.toFixed(2)} s ({frame.bytes.length} bytes)</p>)}</>}
  {busy&&<button onClick={()=>{active.current?.abort();active.current=null;setBusy(false);setPreview(null);}}>Cancel</button>}
  <p role="status">{status}</p>
 </section>;
}
