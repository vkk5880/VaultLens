/// <reference types="vite/client" />
import * as duckdb from '@duckdb/duckdb-wasm';
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import { serveWorker } from '../core/contracts/worker-codec';
import { localBinaryCodec,unpackLocal,encodeResult } from '../core/knowledge/local-processing';
import { validateDataset } from '../core/knowledge/dataset-batches';
import { exactGroupOrder } from '../core/tools/analytics-order';
import { compileAnalytics,analyticsQuerySchema } from '../core/tools/analytics-query';
import { hardenAnalytics,insertDataset } from '../core/tools/analytics-isolation';
import { buildResult } from '../core/tools/analytics-result';
const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
// Only invoked by the host after same-origin asset/CSP and engine capability proof.
serveWorker(endpoint,localBinaryCodec,async(packet,ctx)=>{
 const {metadata,bytes}=unpackLocal(packet);
 const input=validateDataset(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)));
 const manifest=input.manifest,query=analyticsQuerySchema.parse(metadata);
 const check=()=>{if(ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('CANCELLED');};
 const worker=new Worker(workerUrl),db=new duckdb.AsyncDuckDB(new duckdb.VoidLogger(),worker);
 try{
  await db.instantiate(wasmUrl);check();
  await db.open({path:':memory:',accessMode:duckdb.DuckDBAccessMode.READ_WRITE});
  const connection=await db.connect();
  try{
   await hardenAnalytics(connection);check();
   await insertDataset(connection,input,check);
   const compiled=compileAnalytics(query,manifest);
   const execute=async(sql:string)=>{
    check();const stmt=await connection.prepare(sql);
    try{
     const result=await stmt.query(...compiled.params);check();
     return result.toArray().map(row=>{
      const maybeJson=(row as {toJSON?:()=>Record<string,unknown>}).toJSON;
      return typeof maybeJson==='function'?maybeJson.call(row):{...(row as Record<string,unknown>)};
     });
    }
    finally{await stmt.close();}
   };
   const count=(await execute(compiled.countSql))[0]?.row_count;
   const groups=compiled.cardinalitySql?(await execute(compiled.cardinalitySql))[0]?.group_count:'1';
   if(typeof groups!=='string'||!/^\d{1,5}$/.test(groups)||Number(groups)>10000)throw new Error('QUOTA');
   const rows=await execute(compiled.sql);
   if(new TextEncoder().encode(JSON.stringify(rows)).length>8*1024*1024)throw new Error('QUOTA');
   const selected=compiled.exactOrder?exactGroupOrder(rows,query,manifest):rows;
   return encodeResult(buildResult(manifest,query,selected,count,groups));
  }finally{await connection.close();}
 }finally{try{await db.terminate();}finally{worker.terminate();}}
});
