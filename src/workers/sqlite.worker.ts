import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import { z } from 'zod';
import { INDEX_SQL,ftsQuery } from '../core/knowledge/index-schema';
const row=z.object({id:z.string().min(1).max(128),recordId:z.string().uuid(),revision:z.number().int().positive().safe(),body:z.string().max(131072)}).strict();
const request=z.object({id:z.string().uuid(),rows:z.array(row).max(1000),query:z.string().max(512),limit:z.number().int().min(1).max(20)}).strict();
const worker=globalThis as unknown as {onmessage:((event:MessageEvent<unknown>)=>void)|null;postMessage:(message:unknown)=>void};
let busy=false;
worker.onmessage=async event=>{
 const parsed=request.safeParse(event.data);
 if(!parsed.success||busy)return;
 busy=true;
 const {id,rows,query,limit}=parsed.data;
 try{
   if(rows.reduce((n,r)=>n+r.body.length,0)>8*1024*1024)throw new Error('INDEX_BUDGET');
   const sqlite=await sqlite3InitModule({print:()=>{},printErr:()=>{}});
   // Exact operation corpus; no persistent or shared private ranking statistics.
   const db=new sqlite.oo1.DB(':memory:','c');
   try {
     for(const sql of INDEX_SQL)db.exec(sql);
     db.exec('BEGIN');
     for(const r of rows){
       db.exec({sql:'INSERT INTO chunks VALUES (?,?,?,?)',bind:[r.id,r.recordId,r.revision,r.body]});
       db.exec({sql:'INSERT INTO lexical VALUES (?,?)',bind:[r.id,r.body]});
     }
     db.exec('COMMIT');
     const match=ftsQuery(query);
     const results:unknown[]=[];
     if(match)db.exec({sql:'SELECT id, -bm25(lexical) AS score FROM lexical WHERE lexical MATCH ? ORDER BY score DESC,id LIMIT ?',bind:[match,limit],rowMode:'object',callback:row=>{results.push(row);}});
     worker.postMessage({id,status:'success',results});
   }finally{db.close();}
 }catch{worker.postMessage({id,status:'unavailable'});}
 finally{busy=false;}
};
