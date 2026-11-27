import {z} from 'zod';
import {manifestSchema,normalizeCell} from './dataset';
import type {DatasetPreview,TypedRow} from './dataset';
const encoder=new TextEncoder();
export const BATCH_BYTES=1024*1024;
export const DATASET_BYTES=8*1024*1024;
const rowSchema=z.object({row:z.number().int().min(2).max(100001),
 cells:z.array(z.union([z.string().max(BATCH_BYTES),z.boolean(),z.null()])).min(1).max(256)}).strict();
const previewSchema=z.object({manifest:manifestSchema,rows:z.array(rowSchema).max(100000)}).strict();
export function validateDataset(input:unknown):DatasetPreview{
 const data=previewSchema.parse(input),{manifest:m,rows}=data;
 if(rows.length!==m.rowCount)throw new Error('INVALID_INPUT');
 const nulls=m.columns.map(()=>0),rejected=new Set(m.rejected);
 let last=1,bytes=0;
 for(const row of rows){
  if(row.row<=last||row.cells.length!==m.columns.length||rejected.has(row.row))throw new Error('INVALID_INPUT');
  last=row.row;
  for(let i=0;i<row.cells.length;i++){
   const v=row.cells[i]!;
   if(v===null)nulls[i]=nulls[i]!+1;
   if(normalizeCell(v===null?null:String(v),m.columns[i]!)!==v)throw new Error('INVALID_INPUT');
  }
  const size=encoder.encode(JSON.stringify(row)).length+1;
  if(size+2>BATCH_BYTES)throw new Error('QUOTA');
  bytes+=size;if(bytes>DATASET_BYTES)throw new Error('QUOTA');
 }
 if(last>1+m.rowCount+m.rejected.length||m.rejected.some(n=>n>1+m.rowCount+m.rejected.length)||
  nulls.some((n,i)=>n!==m.nullCounts[i]))throw new Error('INVALID_INPUT');
 return data;
}
export function makeBatches(rows:readonly TypedRow[]):string[]{
 const batches:string[]=[];let parts:string[]=[],size=2,total=0;
 const flush=()=>{if(parts.length){batches.push('['+parts.join(',')+']');parts=[];size=2;}};
 for(const row of rows){
  const text=JSON.stringify(row),n=encoder.encode(text).length;
  if(n+2>BATCH_BYTES)throw new Error('QUOTA');
  if(size+n+(parts.length?1:0)>BATCH_BYTES)flush();
  size+=n+(parts.length?1:0);total+=n+1;
  if(total>DATASET_BYTES)throw new Error('QUOTA');parts.push(text);
 }
 flush();return batches;
}
export function readBatches(batches:readonly string[]):unknown[]{
 const rows:unknown[]=[];let bytes=0;
 if(batches.length>100000)throw new Error('QUOTA');
 for(const batch of batches){
  const n=encoder.encode(batch).length;bytes+=n;
  if(n>BATCH_BYTES||bytes>DATASET_BYTES)throw new Error('QUOTA');
  const data:unknown=JSON.parse(batch);
  if(!Array.isArray(data)||data.length<1||rows.length+data.length>100000)throw new Error('INVALID_INPUT');
  for(const row of data)rows.push(row);
 }
 return rows;
}
