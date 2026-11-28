import {useState} from 'react';
import type {AnalyticsResult} from '../core/tools/analytics-result';
import {prepareAnalyticsCsv,resultHeaders} from '../core/tools/analytics-export';

export type ChartKind='bar'|'line'|'scatter'|'table';
type Props={result:AnalyticsResult;kind?:ChartKind;aggregate?:number};
function safePlot(value:string|null){
 if(value===null||!/^-?\d+(?:\.\d+)?$/.test(value))return null;
 const n=Number(value);
 const digits=value.replace(/[-.]/g,'').replace(/^0+/,'');
 return Number.isFinite(n)&&digits.length<=15&&Math.abs(n)<=Number.MAX_SAFE_INTEGER?n:null;
}
function boundLabel(value:string,max=256){
 return value.length<=max?value:value.slice(0,max-1)+'…';
}
/** The table always preserves exact result strings; visuals never supply authoritative values. */
export function AnalyticsChart({result,kind='bar',aggregate=0}:Props){
 const [exportStatus,setExportStatus]=useState('');
 const headers=resultHeaders(result);
 const rows=result.rows;
 const selected=result.query.aggregates[aggregate];
 const col=selected&&'column' in selected?result.manifest.columns.find(c=>c.id===selected.column):undefined;
 const unitMeta=[col?.currency,col?.unit,col&&col.type==='decimal'?'scale '+col.scale:null].filter(Boolean).join(' · ');
 const seriesLabel=boundLabel(headers[result.query.groups.length+aggregate]??'aggregate');
 const points=rows.map((r,i)=>({x:i,y:safePlot(r.aggregates[aggregate]?.value??null)}));
 const valid=kind!=='table'&&rows.length>0&&rows.length<=50&&points.every(p=>p.y!==null);
 const values=points.map(p=>p.y??0),min=Math.min(0,...values),max=Math.max(0,...values);
 const span=max-min||1,step=600/Math.max(1,rows.length);
 const y=(n:number)=>170-(n-min)/span*150;
 const x=(i:number)=>20+step*(i+.5);
 function exportCsv(){
  if(!window.confirm('Export these exact analytics results to a local formula-neutral CSV file? Nothing leaves this device.'))return;
  try{
   const csv=prepareAnalyticsCsv(result,true);
   const blob=new Blob([csv],{type:'text/csv;charset=utf-8'});
   const url=URL.createObjectURL(blob);
   try{
    const link=document.createElement('a');
    link.href=url;
    link.download='analytics-rev-'+result.manifest.source.revision+'.csv';
    link.rel='noopener';
    document.body.appendChild(link);link.click();link.remove();
    setExportStatus('Formula-neutral CSV exported locally.');
   }finally{
    window.setTimeout(()=>{if(typeof URL.revokeObjectURL==='function')URL.revokeObjectURL(url);},0);
   }
  }catch{
   setExportStatus('CSV export unavailable or exceeds local export limits.');
  }
 }
 return <section aria-label="Analytics results">
  <p>{result.filteredRows} matching rows · {result.groupCount} groups · rev {result.manifest.source.revision} · {result.query.filters.length} {result.query.filters.length===1?'filter':'filters'}{unitMeta?' · '+unitMeta:''}{result.truncated?' · truncated result':''}{result.manifest.partial?' · partial import':''}</p>
  {valid&&<svg viewBox="0 0 640 200" role="img" aria-label={kind+' chart of '+seriesLabel+'; exact values in table'}>
   <line x1="20" x2="620" y1={y(0)} y2={y(0)} stroke="currentColor"/>
   {kind==='bar'&&values.map((v,i)=><rect key={i} x={x(i)-step*.3} y={Math.min(y(0),y(v))} width={step*.6} height={Math.abs(y(v)-y(0))} fill="currentColor"/>)}
   {kind==='line'&&<polyline points={values.map((v,i)=>x(i)+','+y(v)).join(' ')} fill="none" stroke="currentColor"/>}
   {kind!=='bar'&&values.map((v,i)=><circle key={i} cx={x(i)} cy={y(v)} r="4" fill="currentColor"/>)}
   <text x="20" y="195" fontSize="11">{boundLabel('Result row order · '+seriesLabel+' · visual approximation')}</text>
  </svg>}
  {!valid&&kind!=='table'&&<p>Chart unavailable for these values. Use the exact result table.</p>}
  <table><caption>Exact aggregate results</caption><thead><tr>{headers.map((h,i)=><th scope="col" key={i}>{boundLabel(h)}</th>)}</tr></thead>
   <tbody>{rows.map((r,i)=><tr key={i}>{[...r.groups,...r.aggregates.map(a=>a.value)].map((v,j)=><td key={j}>{v??'—'}</td>)}</tr>)}</tbody></table>
  <button type="button" onClick={exportCsv}>Export formula-neutral CSV</button>
  {exportStatus&&<p role="status">{exportStatus}</p>}
 </section>;
}