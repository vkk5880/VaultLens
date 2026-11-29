import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import {serveWorker} from '../core/contracts/worker-codec';
import {indexCodec} from '../core/knowledge/index-codec';
import {INDEX_SQL,ftsQuery} from '../core/knowledge/index-schema';

const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
serveWorker(endpoint,indexCodec,async(input,context)=>{
 const check=()=>{if(context.signal.aborted||performance.now()>=context.deadline)throw new Error('CANCELLED');};
 check();
 const match=ftsQuery(input.query);
 if(!match||input.rows.length===0)return {results:[]};
 const sqlite=await sqlite3InitModule({print:()=>{},printErr:()=>{}});
 check();
 // Disposable exact corpus, not the persistent OPFS index. No shared ranking statistics.
 const db=new sqlite.oo1.DB(':memory:','c');
 try{
  for(const sql of INDEX_SQL)db.exec(sql);
  db.exec('BEGIN');
  for(const row of input.rows){
   check();
   db.exec({sql:'INSERT INTO chunks VALUES (?,?,?,?)',bind:[row.id,row.recordId,row.revision,row.body]});
   db.exec({sql:'INSERT INTO lexical VALUES (?,?)',bind:[row.id,row.body]});
  }
  db.exec('COMMIT');
  const results:{id:string;score:number}[]=[];
  db.exec({sql:'SELECT id, -bm25(lexical) AS score FROM lexical WHERE lexical MATCH ? ORDER BY score DESC,id LIMIT ?',bind:[match,input.limit],
   rowMode:'object',callback:row=>{
    check();const data=row as {id:unknown;score:unknown};
    if(typeof data.id!=='string'||typeof data.score!=='number'||!Number.isFinite(data.score))throw new Error('INVALID_RESULT');
    results.push({id:data.id,score:data.score});
   }});
  return {results};
 }finally{db.close();}
});
