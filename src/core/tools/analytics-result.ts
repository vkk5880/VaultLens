import { z } from 'zod';
import { analyticsQuerySchema } from './analytics-query';
import type { AnalyticsQuery } from './analytics-query';
import { manifestSchema, normalizeCell } from '../knowledge/dataset';
import type { DatasetManifest,DatasetColumn } from '../knowledge/dataset';
import { exactAverage,formatDecimal,minorUnits } from './decimal';
const count=z.string().regex(/^(?:0|[1-9][0-9]{0,5})$/);
const value=z.string().max(1024*1024).nullable();
export const resultSchema=z.object({version:z.literal(1),manifest:manifestSchema,query:analyticsQuerySchema,
 filteredRows:count,groupCount:count,truncated:z.boolean(),rows:z.array(z.object({
 groups:z.array(value).max(2),aggregates:z.array(z.object({value,denominator:count}).strict()).min(1).max(5),
 filteredRows:count}).strict()).max(50)}).strict();
export type AnalyticsResult=z.infer<typeof resultSchema>;
function exactCount(input:unknown):string{
 const v=count.parse(input);if(BigInt(v)>100000n)throw new Error('INVALID_INPUT');return v;
}
function exactValue(input:unknown,column:DatasetColumn):string|null{
 if(input===null)return null;
 if(typeof input!=='string')throw new Error('INVALID_INPUT');
 const canonical=normalizeCell(input,column);
 return canonical===null?null:String(canonical);
}
export function buildResult(manifest:DatasetManifest,query:AnalyticsQuery,raw:readonly Record<string,unknown>[],
 filtered:unknown,groups:unknown):AnalyticsResult{
 const filteredRows=exactCount(filtered),groupCount=exactCount(groups);
 if(BigInt(filteredRows)>BigInt(manifest.rowCount)||BigInt(groupCount)>10000n||
  raw.length!==Math.min(query.limit,Number(groupCount)))throw new Error('INVALID_INPUT');
 const col=(id:string)=>{const c=manifest.columns.find(c=>c.id===id);if(!c)throw new Error('INVALID_INPUT');return c;};
 const rows=raw.map(row=>{
  const filteredRows=exactCount(row.filtered_count);
  const aggregates=query.aggregates.map((a,i)=>{
   const key='a'+(i+1);
   if(a.op==='countRows'){
    const value=exactCount(row[key]);if(value!==filteredRows)throw new Error('INVALID_INPUT');return {value,denominator:filteredRows};
   }
   if(a.op==='countNonNull'){
    const value=exactCount(row[key]);if(BigInt(value)>BigInt(filteredRows))throw new Error('INVALID_INPUT');return {value,denominator:value};
   }
   const c=col(a.column),denominator=exactCount(row[key+'_count']);
   if(BigInt(denominator)>BigInt(filteredRows))throw new Error('INVALID_INPUT');
   if(denominator==='0'){if(row[key]!==null)throw new Error('INVALID_INPUT');return {value:null,denominator};}
   const value=exactValue(row[key],c);
   if(value===null)throw new Error('INVALID_INPUT');
   if(a.op==='avg')return {value:exactAverage(minorUnits(value,c.scale),BigInt(denominator),c.scale,c.scale),denominator};
   return {value,denominator};
  });
  return {groups:query.groups.map(g=>exactValue(row[g],col(g))),aggregates,filteredRows};
 });
 if(rows.some(r=>BigInt(r.filteredRows)>BigInt(filteredRows))||
  rows.reduce((n,r)=>n+BigInt(r.filteredRows),0n)>BigInt(filteredRows))throw new Error('INVALID_INPUT');
 return resultSchema.parse({version:1,manifest,query,filteredRows,groupCount,truncated:BigInt(groupCount)>BigInt(query.limit),rows});
}
export function displayExact(value:string|null,scale:number):string{
 return value===null?'—':formatDecimal(minorUnits(value,scale),scale);
}
