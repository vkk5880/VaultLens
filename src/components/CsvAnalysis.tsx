import {useEffect,useState} from 'react';
import type {DatasetManifest} from '../core/knowledge/dataset';
import type {AnalyticsQuery} from '../core/tools/analytics-query';
import type {AnalyticsResult} from '../core/tools/analytics-result';
import {AnalyticsChart} from './AnalyticsChart';
import type {ChartKind} from './AnalyticsChart';

type Props={manifest:DatasetManifest;result?:AnalyticsResult;busy:boolean;onQuery:(query:AnalyticsQuery)=>void};
const canonical=(v:unknown):unknown=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?
 Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b)).map(([k,val])=>[k,canonical(val)])):v;
const sameManifest=(a:DatasetManifest,b:DatasetManifest)=>JSON.stringify(canonical(a))===JSON.stringify(canonical(b));
export function CsvAnalysis({manifest,result,busy,onQuery}:Props){
 const [column,setColumn]=useState(manifest.columns[0]?.id??'');
 const [operation,setOperation]=useState<'countRows'|'countNonNull'|'sum'|'avg'|'min'|'max'>('countRows');
 const [group,setGroup]=useState('');
 const [kind,setKind]=useState<ChartKind>('bar');
 useEffect(()=>{
  if(!manifest.columns.some(c=>c.id===column))setColumn(manifest.columns[0]?.id??'');
  if(group&&!manifest.columns.some(c=>c.id===group))setGroup('');
 },[manifest,column,group]);
 const numeric=manifest.columns.find(c=>c.id===column);
 const invalid=operation!=='countRows'&&(!numeric||(['sum','avg'].includes(operation)&&!['integer','decimal'].includes(numeric.type)));
 const current=result&&sameManifest(result.manifest,manifest)?result:undefined;
 return <section aria-label="Local CSV analysis">
  <p>{manifest.rowCount} typed rows{manifest.partial?' · '+manifest.rejected.length+' rejected':''}</p>
  <form onSubmit={e=>{e.preventDefault();if(busy||invalid)return;
   onQuery({version:1,datasetId:manifest.source.id,revision:manifest.source.revision,filters:[],groups:group?[group]:[],
    aggregates:[operation==='countRows'?{op:operation}:{op:operation,column}],order:[],limit:50});}}>
   <label>Operation<select value={operation} onChange={e=>setOperation(e.target.value as typeof operation)}>
    {(['countRows','countNonNull','sum','avg','min','max'] as const).map(op=><option key={op} value={op}>{op}</option>)}
   </select></label>
   <label>Column<select value={column} disabled={operation==='countRows'} onChange={e=>setColumn(e.target.value)}>
    {manifest.columns.map(c=><option key={c.id} value={c.id}>{c.label||c.id}</option>)}
   </select></label>
   <label>Group by<select value={group} onChange={e=>setGroup(e.target.value)}><option value="">None</option>
    {manifest.columns.map(c=><option key={c.id} value={c.id}>{c.label||c.id}</option>)}
   </select></label>
   <label>View<select value={kind} onChange={e=>setKind(e.target.value as ChartKind)}>
    {(['bar','line','scatter','table'] as const).map(v=><option key={v} value={v}>{v}</option>)}
   </select></label>
   <button type="submit" disabled={busy||invalid}>{busy?'Computing…':'Calculate locally'}</button>
  </form>
  {current&&<AnalyticsChart result={current} kind={kind}/>}
 </section>;
}
