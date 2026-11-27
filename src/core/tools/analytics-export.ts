import type {AnalyticsResult} from './analytics-result';
import {resultSchema} from './analytics-result';

/** Formula-like text is escaped, including whitespace/control-prefixed formulas. */
export function csvField(value:string,untrusted=true):string{
 const text=untrusted&&/^[\s\u0000-\u001f]*[=+\-@]/u.test(value)?"'"+value:value;
 return '"'+text.replaceAll('"','""')+'"';
}
export function resultHeaders(result:AnalyticsResult):string[]{
 const column=(id:string)=>result.manifest.columns.find(c=>c.id===id);
 return [...result.query.groups.map(id=>column(id)?.label??id),
  ...result.query.aggregates.map(a=>{
   if(!('column' in a))return 'Row count';
   const c=column(a.column);
   const unit=a.op==='countNonNull'?null:c?.currency??c?.unit;
   return a.op+' '+(c?.label??a.column)+(unit?' ('+unit+')':'');
  })];
}
/** Creates data for the host's existing explicit export review. Never downloads or transmits. */
export function prepareAnalyticsCsv(input:unknown,authorized:boolean):string{
 if(!authorized)throw new Error('POLICY_DENIED');
 const result=resultSchema.parse(input);
 const lines=[resultHeaders(result).map(x=>csvField(x)).join(',')];
 for(const row of result.rows){
  if(row.groups.length!==result.query.groups.length||row.aggregates.length!==result.query.aggregates.length)throw new Error('INVALID_INPUT');
  const aggregates=row.aggregates.map((a,i)=>{
   const spec=result.query.aggregates[i]!;
   const col='column' in spec?result.manifest.columns.find(c=>c.id===spec.column):undefined;
   const numeric=spec.op==='countRows'||spec.op==='countNonNull'||col?.type==='integer'||col?.type==='decimal';
   return csvField(a.value??'',!(numeric&&/^-?\d+(?:\.\d+)?$/.test(a.value??'')));
  });
  lines.push([...row.groups.map(x=>csvField(x??'')),...aggregates].join(','));
 }
 const csv=lines.join('\r\n')+'\r\n';
 if(new TextEncoder().encode(csv).length>180000)throw new Error('QUOTA');
 return csv;
}
