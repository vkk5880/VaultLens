import {useEffect,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {DatasetManifest} from '../core/knowledge/dataset';
import type {AggregateSelection as Selection} from '../core/ai/cloud-aggregate-session';

export function AggregateSelection({workspace,onChange,disabled}:{workspace:LocalWorkspace;onChange:(value:Selection|null)=>void;disabled:boolean}){
 const [records,setRecords]=useState<{id:string;revision:number;title:string}[]>([]);
 const [manifest,setManifest]=useState<DatasetManifest|null>(null);
 const [selected,setSelected]=useState(''),[column,setColumn]=useState(''),[contributor,setContributor]=useState(''),[alias,setAlias]=useState('');
 const [confirmed,setConfirmed]=useState(false),[error,setError]=useState('');
 useEffect(()=>{let live=true;void workspace.list().then(({records})=>{if(live)setRecords(records.filter(r=>r.metadata.kind==='document'&&r.metadata.policy.egress==='APPROVED_CLOUD'&&r.payload.mime==='text/csv').map(r=>({id:r.metadata.id,revision:r.metadata.revision,title:r.payload.title})));}).catch(()=>{if(live)setError('No approved datasets available.');});return()=>{live=false;};},[workspace]);
 useEffect(()=>{const controller=new AbortController(),record=records.find(r=>r.id===selected);
  setManifest(null);setColumn('');setContributor('');setAlias('');setConfirmed(false);
  if(record)void workspace.loadAttachmentDataset(record.id,record.revision,controller.signal).then(value=>{if(!controller.signal.aborted){setManifest(value);setError(value?'':'Confirm a typed dataset first.');}}).catch(()=>{if(!controller.signal.aborted)setError('Dataset unavailable.');});
  return()=>controller.abort();
 },[workspace,records,selected]);
 useEffect(()=>{const spec=manifest?.columns.find(c=>c.id===column);
  onChange(manifest&&spec&&(spec.type==='integer'||spec.type==='decimal')&&manifest.columns.some(c=>c.id===contributor&&c.type==='string')&&/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(alias)&&confirmed?
   {id:manifest.source.id,revision:manifest.source.revision,columns:[{alias,column,type:spec.type,publicConfirmed:true}],contributor,confirmed:true}:null);
 },[manifest,column,contributor,alias,confirmed,onChange]);
 return <fieldset disabled={disabled}><legend>Public aggregate source</legend>
  <p>Only one numeric column, one public alias and independently verified public data. No rows or contributor IDs leave the device.</p>
  <label>Dataset<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Select</option>{records.map(r=><option key={r.id} value={r.id}>{r.title}</option>)}</select></label>
  {manifest&&<><label>Numeric column<select value={column} onChange={e=>{setColumn(e.target.value);setConfirmed(false);}}><option value="">Select</option>{manifest.columns.filter(c=>c.type==='integer'||c.type==='decimal').map(c=><option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
  <label>Contributor identifier (local only)<select value={contributor} onChange={e=>{setContributor(e.target.value);setConfirmed(false);}}><option value="">Select</option>{manifest.columns.filter(c=>c.type==='string').map(c=><option key={c.id} value={c.id}>{c.label}</option>)}</select></label>
  <label>Public column alias<input value={alias} maxLength={32} onChange={e=>{setAlias(e.target.value);setConfirmed(false);}}/></label>
  <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>This source and alias are independently public, nonpersonal and nonconfidential.</label></>}
  <p role="status">{error}</p>
 </fieldset>;
}
