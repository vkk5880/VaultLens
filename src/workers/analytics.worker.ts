/// <reference types="vite/client" />
import * as duckdb from '@duckdb/duckdb-wasm';
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import { z } from 'zod';
import { serveWorker } from '../core/contracts/worker-codec';
import { localBinaryCodec,unpackLocal,encodeResult } from '../core/knowledge/local-processing';
import { manifestSchema,prepareDataset } from '../core/knowledge/dataset';
import { parseCsv } from '../core/tools/csv-parser';
import { compileAnalytics,analyticsQuerySchema } from '../core/tools/analytics-query';
import { hardenAnalytics,insertDataset } from '../core/tools/analytics-isolation';
import { buildResult } from '../core/tools/analytics-result';
const options=z.object({manifest:manifestSchema,query:analyticsQuerySchema}).strict();
const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
// Only invoked by the host after same-origin asset/CSP and engine capability proof.
serveWorker(endpoint,localBinaryCodec,async(packet,ctx)=>{
 const {metadata,bytes}=unpackLocal(packet);
 const {manifest,query}=options.parse(metadata);
 const check=()=>{if(ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('CANCELLED');};
 const worker=new Worker(workerUrl),db=new duckdb.AsyncDuckDB(new duckdb.VoidLogger(),worker);
 try{
  await db.instantiate(wasmUrl);check();
  await db.open({path:':memory:',accessMode:duckdb.DuckDBAccessMode.READ_WRITE});
  const connection=await db.connect();
  try{
   await hardenAnalytics(connection);check();
   const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),b=>b.toString(16).padStart(2,'0')).join('');
   if(hash!==manifest.hash)throw new Error('STALE_OPERATION');
   function* chunks(){for(let i=0;i<bytes.length;i+=65536){check();yield bytes.subarray(i,i+65536);}}
   const input=prepareDataset(parseCsv(chunks(),manifest.delimiter,manifest.partial),{
    source:manifest.source,hash,timezone:manifest.timezone,columns:manifest.columns.map(({type,scale,unit,currency})=>({type,scale,unit,currency})),
    confirmPartial:manifest.partial});
   if(JSON.stringify(input.manifest)!==JSON.stringify(manifest))throw new Error('STALE_OPERATION');
   await insertDataset(connection,input,check);
   const compiled=compileAnalytics(query,manifest);
   const execute=async(sql:string)=>{
    check();const stmt=await connection.prepare(sql);
    try{const result=await stmt.query(...compiled.params);check();return result.toArray() as unknown as Record<string,unknown>[];}
    finally{await stmt.close();}
   };
   const count=(await execute(compiled.countSql))[0]?.row_count;
   const groups=compiled.cardinalitySql?(await execute(compiled.cardinalitySql))[0]?.group_count:'1';
   if(typeof groups!=='string'||!/^\d{1,5}$/.test(groups)||Number(groups)>10000)throw new Error('QUOTA');
   const rows=await execute(compiled.sql);
   return encodeResult(buildResult(manifest,query,rows,count,groups));
  }finally{await connection.close();}
 }finally{try{await db.terminate();}finally{worker.terminate();}}
});
