import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {OfficePreview} from '../core/knowledge/optional-attachment';
import type {DatasetColumn,DatasetManifest} from '../core/knowledge/dataset';
import type {AnalyticsResult} from '../core/tools/analytics-result';
import {CsvAnalysis} from './CsvAnalysis';
type Choice=Omit<DatasetColumn,'id'|'label'>;
type Workbook=Extract<OfficePreview,{kind:'xlsx'}>;
export function WorkbookDatasetPanel({workspace,id,revision,workbook}:{workspace:LocalWorkspace;id:string;revision:number;workbook:Workbook}){
 const [sheet,setSheet]=useState(''),[columns,setColumns]=useState<Choice[]>([]),[dateConfirmed,setDateConfirmed]=useState(false),[cache,setCache]=useState(false);
 const [preview,setPreview]=useState<DatasetManifest|null>(null),[manifest,setManifest]=useState<DatasetManifest|null>(null),[result,setResult]=useState<AnalyticsResult|undefined>();
 const [busy,setBusy]=useState(false),[status,setStatus]=useState('');const active=useRef<AbortController|null>(null);
 useEffect(()=>{const c=new AbortController();void workspace.loadAttachmentDataset(id,revision,c.signal).then(m=>{if(!c.signal.aborted)setManifest(m);}).catch(()=>{});return()=>{c.abort();active.current?.abort();};},[workspace,id,revision]);
 async function run(task:(signal:AbortSignal)=>Promise<void>){
  if(active.current)return;const c=new AbortController();active.current=c;setBusy(true);setStatus('');
  try{await task(c.signal);}catch{if(!c.signal.aborted)setStatus('Worksheet operation denied, invalid or stale.');}
  finally{if(active.current===c){active.current=null;if(!c.signal.aborted)setBusy(false);}}
 }
 const selected=workbook.sheets.find(s=>s.name===sheet);
 if(!workspace.attachmentAvailable('analytics'))return <p>Worksheet analytics requires verified local analytics.</p>;
 return <section aria-label="Typed worksheet import">
  {!manifest&&<><label>Worksheet<select value={sheet} disabled={busy} onChange={e=>{
   const name=e.target.value,s=workbook.sheets.find(x=>x.name===name);
   const width=s?.cells.reduce((max,c)=>Math.max(max,c.column),0)??0;setSheet(name);setColumns(Array.from({length:width},()=>({type:'string',scale:0,unit:null,currency:null})));setPreview(null);setDateConfirmed(false);setCache(false);
  }}><option value="">Select one worksheet</option>{workbook.sheets.map(s=><option key={s.name}>{s.name}</option>)}</select></label>
  {selected&&<fieldset disabled={busy}><legend>Explicit types (first physical row is the header)</legend>{columns.map((col,i)=><div key={i}>
   <label>{selected.cells.find(c=>c.row===1&&c.column===i+1)?.value??'Column '+(i+1)}<select value={col.type} onChange={e=>{setPreview(null);setColumns(old=>old.map((v,n)=>n===i?{type:e.target.value as Choice['type'],scale:0,unit:null,currency:null}:v));}}>{['string','integer','decimal','boolean','date','timestamp'].map(t=><option key={t}>{t}</option>)}</select></label>
   {col.type==='decimal'&&<label>Scale<input type="number" min="0" max="18" value={col.scale} onChange={e=>{setPreview(null);setColumns(old=>old.map((v,n)=>n===i?{...v,scale:Number(e.target.value)}:v));}}/></label>}
  </div>)}
  <label><input type="checkbox" checked={dateConfirmed} onChange={e=>{setDateConfirmed(e.target.checked);setPreview(null);}}/>Confirm {workbook.dateSystem} date system and UTC interpretation</label>
  <label><input type="checkbox" checked={cache} onChange={e=>{setCache(e.target.checked);setPreview(null);}}/>Accept saved formula values; never recalculate formulas</label>
  <button disabled={!dateConfirmed||!columns.length} onClick={()=>void run(async signal=>{const m=await workspace.previewWorkbookDataset(id,revision,{sheet,columns,dateSystem:workbook.dateSystem,dateSystemConfirmed:true,acceptFormulaCache:cache,confirmPartial:true},signal);if(!signal.aborted)setPreview(m);})}>Validate worksheet locally</button></fieldset>}
  {preview&&<><p>{preview.rowCount} accepted; {preview.rejected.length} rejected.</p><button disabled={busy} onClick={()=>void run(async signal=>{
   if(preview.partial&&!window.confirm('Confirm excluding rejected physical rows?'))return;
   const m=await workspace.confirmAttachmentCsv(preview,true,signal);if(!signal.aborted){setManifest(m);setPreview(null);}
  })}>Confirm immutable worksheet dataset</button></>}</>}
  {manifest&&<><p>Selected worksheet: {manifest.worksheet?.name}</p><CsvAnalysis manifest={manifest} {...(result?{result}:{})} busy={busy} onQuery={q=>void run(async signal=>{setResult(undefined);const answer=await workspace.queryAttachmentCsv(manifest,q,signal);if(!signal.aborted)setResult(answer);})}/></>}
  {busy&&<button onClick={()=>{active.current?.abort();active.current=null;setBusy(false);}}>Cancel</button>}<p role="status">{status}</p>
 </section>;
}
