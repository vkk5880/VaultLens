import { z } from 'zod';
import { source } from '../contracts/domain';
import { dateOnly, instant } from '../contracts/domain';
import { CSV_LIMITS } from '../tools/csv-parser';
import type { CsvPreview } from '../tools/csv-parser';
import { minorUnits, formatDecimal } from '../tools/decimal';

export const columnType = z.enum(['string','boolean','date','timestamp','integer','decimal']);
const zone = dateOnly.shape.zone;
export const column = z.object({id:z.string().regex(/^c[1-9][0-9]{0,2}$/),label:z.string().max(1024),
 type:columnType,scale:z.number().int().min(0).max(18),unit:z.string().min(1).max(32).nullable(),
 currency:z.string().regex(/^[A-Z]{3}$/).nullable()}).strict().refine(v=>
 (v.type==='decimal'||v.scale===0)&&((v.type==='decimal'||v.type==='integer')||(!v.unit&&!v.currency)));
export type DatasetColumn = z.infer<typeof column>;
export const manifestSchema=z.object({version:z.literal(1),source,hash:z.string().regex(/^[a-f0-9]{64}$/),
 locale:z.literal('canonical'),timezone:zone,encoding:z.literal('utf-8'),delimiter:z.enum([',',';','\t']),
 worksheet:z.object({name:z.string().min(1).max(256),dateSystem:z.enum(['1900','1904']),cachedFormulas:z.boolean()}).strict().optional(),
 columns:z.array(column).min(1).max(CSV_LIMITS.columns),rowCount:z.number().int().min(0).max(CSV_LIMITS.rows),
 rejected:z.array(z.number().int().min(2).max(CSV_LIMITS.rows+1)).max(CSV_LIMITS.rows),partial:z.boolean(),
 nullCounts:z.array(z.number().int().min(0).max(CSV_LIMITS.rows)).max(CSV_LIMITS.columns)}).strict()
 .refine(v=>v.columns.every((c,i)=>c.id==='c'+(i+1))&&v.nullCounts.length===v.columns.length&&
 v.nullCounts.every(n=>n<=v.rowCount)&&v.partial===(v.rejected.length>0)&&
 v.rejected.every((n,i)=>i===0||n>v.rejected[i-1]!)&&v.rowCount+v.rejected.length<=CSV_LIMITS.rows);
export type DatasetManifest=z.infer<typeof manifestSchema>;
export type TypedCell=string|boolean|null;
export type TypedRow=Readonly<{row:number;cells:readonly TypedCell[]}>;
export type DatasetPreview=Readonly<{manifest:DatasetManifest;rows:readonly TypedRow[]}>;
export function normalizeCell(value:string|null, spec:DatasetColumn):TypedCell{
 if(value===null)return null;
 switch(spec.type){
  case 'string':return value;
  case 'boolean':if(value==='true'||value==='false')return value==='true';break;
  case 'date':return dateOnly.shape.date.parse(value);
  case 'timestamp':if(instant.safeParse(value).success&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value)&&
    new Date(value).toISOString()===value)return value;break;
  case 'integer':case 'decimal':return formatDecimal(minorUnits(value,spec.scale),spec.scale);
 }
 throw new Error('INVALID_INPUT');
}
/** Pure preview only; canonical repository and authorized confirmation own persistence. */
export function prepareDataset(csv:CsvPreview,input:Readonly<{source:unknown;hash:string;timezone:string;
 columns:readonly Omit<DatasetColumn,'id'|'label'>[];confirmPartial:boolean}>):DatasetPreview{
 if(input.columns.length!==csv.header.length||csv.header.length>CSV_LIMITS.columns)throw new Error('INVALID_INPUT');
 const columns=csv.header.map((label,i)=>column.parse({...input.columns[i],label,id:'c'+(i+1)}));
 const rows:TypedRow[]=[],rejected=[...csv.rejected],nullCounts=columns.map(()=>0);
 for(const row of csv.rows){
  try{
   if(row.cells.length!==columns.length)throw new Error('INVALID_INPUT');
   const cells=columns.map((col,i)=>normalizeCell(row.cells[i]!,col));
   cells.forEach((v,i)=>{if(v===null)nullCounts[i]=nullCounts[i]!+1;});
   rows.push(Object.freeze({row:row.row,cells:Object.freeze(cells)}));
  }catch{rejected.push(row.row);}
 }
 if(rejected.length&&!input.confirmPartial)throw new Error('INVALID_INPUT');
 rejected.sort((a,b)=>a-b);
 const manifest=manifestSchema.parse({version:1,source:input.source,hash:input.hash,locale:'canonical',
 timezone:input.timezone,encoding:csv.encoding,delimiter:csv.delimiter,columns,rowCount:rows.length,
 rejected,partial:rejected.length>0,nullCounts});
 return {manifest,rows:Object.freeze(rows)};
}
