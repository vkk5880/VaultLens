import type { AsyncDuckDBConnection } from '@duckdb/duckdb-wasm';
import type { DatasetColumn } from '../knowledge/dataset';
import { normalizeCell } from '../knowledge/dataset';
import type { DatasetPreview } from '../knowledge/dataset';
import { Table,Utf8,makeData,makeVector } from 'apache-arrow';

function utf8VectorFromChunks(chunks:readonly (Uint8Array|null)[]){
 const n=chunks.length,offsets=new Int32Array(n+1);
 const bitmap=new Uint8Array(Math.ceil(n/8));
 let total=0,nullCount=0;
 for(let i=0;i<n;i++){
  const b=chunks[i];
  if(b===null||b===undefined){nullCount++;}
  else{bitmap[i>>3]!|=1<<(i&7);total+=b.byteLength;}
  offsets[i+1]=total;
 }
 const data=new Uint8Array(total);
 for(let i=0,pos=0;i<n;i++){const b=chunks[i];if(b){data.set(b,pos);pos+=b.byteLength;}}
 return makeVector(makeData({type:new Utf8(),offset:0,length:n,nullCount,nullBitmap:nullCount>0?bitmap:undefined,valueOffsets:offsets,data}));
}

export const sqlType=(c:DatasetColumn)=>c.type==='integer'||c.type==='decimal'?'DECIMAL(38,'+c.scale+')':
 c.type==='boolean'?'BOOLEAN':c.type==='date'?'DATE':c.type==='timestamp'?'TIMESTAMP':'VARCHAR';
export const stringProjection=(name:string,c?:DatasetColumn)=>c?.type==='timestamp'?
 "strftime("+name+", '%Y-%m-%dT%H:%M:%S.%gZ')":'CAST('+name+' AS VARCHAR)';
export async function hardenAnalytics(connection:AsyncDuckDBConnection){
 // Every unsupported setting blocks the runtime; no silent fallback.
 for(const sql of ["SET memory_limit='128MB'","SET threads=1","SET temp_directory=''","SET max_temp_directory_size='0B'",
  "SET autoinstall_known_extensions=false","SET autoload_known_extensions=false","SET enable_external_access=false",
  "SET lock_configuration=true"])await connection.query(sql);
 const row=(await connection.query("SELECT current_setting('enable_external_access') AS ext, current_setting('autoinstall_known_extensions') AS install, current_setting('autoload_known_extensions') AS load, current_setting('lock_configuration') AS locked, current_setting('temp_directory') AS scratch")).toArray()[0];
 if(!row||row.ext!==false||row.install!==false||row.load!==false||row.locked!==true||row.scratch!=='')throw new Error('POLICY_DENIED');
}
export async function insertDataset(connection:AsyncDuckDBConnection,dataset:DatasetPreview,check:()=>void){
 const {manifest,rows}=dataset,cols=manifest.columns;
 if(rows.length!==manifest.rowCount)throw new Error('INVALID_INPUT');
 const names=cols.map(c=>'"'+c.id+'"');
 await connection.query('CREATE TABLE dataset ('+cols.map((c,i)=>names[i]+' '+sqlType(c)).join(', ')+')');
 const encoder=new TextEncoder();
 let start=0;
 while(start<rows.length){
  check();let end=start,used=0;
  const colChunks:(Uint8Array|null)[][]=cols.map(()=>[]);
  while(end<rows.length){
   const row=rows[end]!;
   if(row.cells.length!==cols.length)throw new Error('INVALID_INPUT');
   let size=64;
   const encodedRow:(Uint8Array|null)[]=new Array(cols.length);
   for(let i=0;i<cols.length;i++){
    const v=row.cells[i]!;
    const parsed=normalizeCell(v===null?null:String(v),cols[i]!);
    if(parsed!==v)throw new Error('INVALID_INPUT');
    if(v===null){encodedRow[i]=null;size+=8;}
    else{const b=encoder.encode(String(v));encodedRow[i]=b;size+=b.byteLength+8;}
   }
   if(size>1024*1024)throw new Error('QUOTA');
   if(end>start&&used+size>1024*1024)break;
   for(let i=0;i<cols.length;i++)colChunks[i]!.push(encodedRow[i]!);
   used+=size;end++;
  }
  const vectors=Object.fromEntries(cols.map((c,i)=>[c.id,utf8VectorFromChunks(colChunks[i]!)]));
  const table=new Table(vectors);
  await connection.insertArrowTable(table,{name:'staging',create:true});
  const typed=cols.map((c,i)=>'CAST('+names[i]+' AS '+sqlType(c)+') AS '+names[i]);
  // Verify the Arrow ingestion and typed round trip before publishing to the ephemeral query table.
  const normalized=cols.map((c,i)=>stringProjection(names[i]!,c)+' AS '+names[i]);
  const difference=await connection.query('SELECT CAST(COUNT(*) AS VARCHAR) AS n FROM (SELECT '+names.join(',')+
   ' FROM staging EXCEPT ALL SELECT '+normalized.join(',')+' FROM (SELECT '+typed.join(',')+' FROM staging)) AS diff');
  const counted=await connection.query('SELECT CAST(COUNT(*) AS VARCHAR) AS n FROM staging');
  if(difference.toArray()[0]?.n!=='0'||counted.toArray()[0]?.n!==String(end-start))throw new Error('INVALID_INPUT');
  await connection.query('INSERT INTO dataset SELECT '+typed.join(',')+' FROM staging');
  await connection.query('DROP TABLE staging');start=end;
 }
 const counted=await connection.query('SELECT CAST(COUNT(*) AS VARCHAR) AS n FROM dataset');
 if(counted.toArray()[0]?.n!==String(manifest.rowCount))throw new Error('INVALID_INPUT');
}
