import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {DatasetColumn,DatasetManifest} from '../core/knowledge/dataset';
import type {DatasetOptions} from '../core/knowledge/analytics-client';
import type {AnalyticsQuery} from '../core/tools/analytics-query';
import type {AnalyticsResult} from '../core/tools/analytics-result';
import type {CsvHeader} from '../core/knowledge/attachment-workspace';
import {CsvAnalysis} from './CsvAnalysis';
type Choice=Omit<DatasetColumn,'id'|'label'>;
const defaultColumn=():Choice=>({type:'string',scale:0,unit:null,currency:null});
export function CsvAttachmentPanel({workspace,id,revision}:{workspace:LocalWorkspace;id:string;revision:number}){
 const [delimiter,setDelimiter]=useState<DatasetOptions['delimiter']>(','),[header,setHeader]=useState<CsvHeader|null>(null);
 const [columns,setColumns]=useState<Choice[]>([]),[preview,setPreview]=useState<DatasetManifest|null>(null);
 const [manifest,setManifest]=useState<DatasetManifest|null>(null),[result,setResult]=useState<AnalyticsResult|undefined>();
 const [question,setQuestion]=useState(''),[planned,setPlanned]=useState<AnalyticsQuery|null>(null);
 const [busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const active=useRef<AbortController|null>(null);
 useEffect(()=>{const controller=new AbortController();
  if(workspace.attachmentAvailable('analytics'))void workspace.loadAttachmentDataset(id,revision,controller.signal)
   .then(v=>{if(!controller.signal.aborted)setManifest(v);}).catch(()=>{});
  return()=>{controller.abort();active.current?.abort();};
 },[workspace,id,revision]);
 async function run(task:(s:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setStatus('');
  try{await task(c.signal);}catch{if(!c.signal.aborted)setStatus('Invalid data, unavailable engine or stale source.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 if(!workspace.attachmentAvailable('analytics'))return <p>Local CSV analytics is unavailable until the isolated engine is verified.</p>;
 const change=(i:number,update:Partial<Choice>)=>{setPreview(null);setColumns(old=>old.map((v,n)=>n===i?{...v,...update}:v));};
 return <section aria-label="CSV import and analysis">
  {!manifest&&<>
   <label>Delimiter<select disabled={busy} value={delimiter} onChange={e=>{setDelimiter(e.target.value as typeof delimiter);setHeader(null);setPreview(null);}}>
    <option value=",">Comma</option><option value=";">Semicolon</option><option value={'\t'}>Tab</option></select></label>
   <button disabled={busy} onClick={()=>void run(async s=>{const h=await workspace.inspectAttachmentCsv(id,revision,delimiter,s);
    if(!s.aborted){setHeader(h);setColumns(h.header.map(defaultColumn));setPreview(null);}
   })}>Inspect CSV</button>
   {header&&<><p>{header.rows} rows; {header.rejected.length} ragged rows. Choose explicit types; unconfirmed columns remain strings.</p>
    {header.header.map((label,i)=><fieldset key={i} disabled={busy}><legend>{label||'Unnamed column'} ({'c'+(i+1)})</legend>
     <label>Type<select value={columns[i]?.type} onChange={e=>{const type=e.target.value as Choice['type'];change(i,{...defaultColumn(),type});}}>
      {['string','integer','decimal','boolean','date','timestamp'].map(t=><option key={t}>{t}</option>)}</select></label>
     {columns[i]?.type==='decimal'&&<label>Decimal scale<input type="number" min="0" max="18" value={columns[i]?.scale} onChange={e=>change(i,{scale:Number(e.target.value)})}/></label>}
     {['integer','decimal'].includes(columns[i]?.type??'')&&<label>Currency (optional ISO code)<input maxLength={3} value={columns[i]?.currency??''} onChange={e=>change(i,{currency:e.target.value.toUpperCase()||null})}/></label>}
    </fieldset>)}
    <button disabled={busy} onClick={()=>void run(async s=>{
     const m=await workspace.previewAttachmentCsv(id,revision,{columns,timezone:'UTC',delimiter,confirmPartial:true},s);
     if(!s.aborted)setPreview(m);
    })}>Validate typed rows</button></>}
   {preview&&<><p>{preview.rowCount} accepted; {preview.rejected.length} rejected.</p>
    {preview.partial&&<details><summary>Rejected row numbers</summary><pre>{preview.rejected.join(', ')}</pre></details>}
    <button disabled={busy} onClick={()=>void run(async s=>{
     if(preview.partial&&!window.confirm('Explicitly accept the rejected rows being excluded?'))return;
     const m=await workspace.confirmAttachmentCsv(preview,true,s);if(!s.aborted){setManifest(m);setPreview(null);}
    })}>Confirm immutable dataset</button></>}
  </>}
  {manifest&&workspace.attachmentPlannerAvailable&&<fieldset disabled={busy}><legend>Ask the on-device model</legend>
   <label>Analysis question<input value={question} maxLength={4000} onChange={e=>{setQuestion(e.target.value);setPlanned(null);}}/></label>
   <button disabled={!question.trim()} onClick={()=>void run(async signal=>{const q=await workspace.planAttachmentCsv(manifest,question,signal);if(!signal.aborted)setPlanned(q);})}>Propose local query</button>
   {planned&&<><pre>{JSON.stringify(planned,null,2)}</pre><button onClick={()=>void run(async signal=>{setResult(undefined);const answer=await workspace.queryAttachmentCsv(manifest,planned,signal);if(!signal.aborted){setResult(answer);setPlanned(null);}})}>Run reviewed query locally</button><button onClick={()=>setPlanned(null)}>Discard query</button></>}
  </fieldset>}
  {manifest&&<CsvAnalysis manifest={manifest} {...(result?{result}:{})} busy={busy} onQuery={q=>void run(async s=>{
   setResult(undefined);const answer=await workspace.queryAttachmentCsv(manifest,q,s);if(!s.aborted)setResult(answer);
  })}/>}
  {busy&&<button onClick={()=>{active.current?.abort();active.current=null;setBusy(false);}}>Cancel</button>}
  <p role="status">{status}</p>
 </section>;
}
