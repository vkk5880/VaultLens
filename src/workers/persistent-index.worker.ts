import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import {serveWorker} from '../core/contracts/worker-codec';
import {generationCodec} from '../core/knowledge/persistent-index-codec';
import {ftsQuery} from '../core/knowledge/index-schema';

const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
serveWorker(endpoint,generationCodec,async(input,context)=>{
 const check=()=>{if(context.signal.aborted||performance.now()>=context.deadline)throw new Error('CANCELLED');};
 check();
 const file='vaultlens-index-'+input.generation+'.sqlite3';
 const sqlite=await sqlite3InitModule({print:()=>{},printErr:()=>{}});
 check();
 if(!sqlite.oo1.OpfsDb)throw new Error('INDEX_UNAVAILABLE');
 if(input.action==='remove'){
  const directory=await navigator.storage.getDirectory();
  for(const suffix of ['', '-journal','-wal','-shm']){
   check();
   try{await directory.removeEntry(file+suffix);}catch(e){if(!(e instanceof DOMException)||e.name!=='NotFoundError')throw e;}
   try{await directory.getFileHandle(file+suffix);throw new Error('INDEX_CLEANUP_PENDING');}
   catch(e){if(!(e instanceof DOMException)||e.name!=='NotFoundError')throw e;}
  }
  return {action:'remove',removed:true};
 }
 const db=new sqlite.oo1.OpfsDb('/'+file,input.action==='build'?'c':'r');
 try{
  if(input.action==='build'){
   db.exec('CREATE TABLE records(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL)');
   db.exec('CREATE TABLE tags(recordId TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(recordId,tag))');
   db.exec('CREATE VIRTUAL TABLE lexical USING fts5(id UNINDEXED,title,body,tags,tokenize="unicode61 remove_diacritics 0")');
   db.exec('BEGIN');
   for(const row of input.rows){
    check();
    db.exec({sql:'INSERT INTO records VALUES(?,?,?,?)',bind:[row.id,row.revision,row.title,row.body]});
    for(const tag of new Set(row.tags))db.exec({sql:'INSERT INTO tags VALUES(?,?)',bind:[row.id,tag]});
    db.exec({sql:'INSERT INTO lexical VALUES(?,?,?,?)',bind:[row.id,row.title,row.body,row.tags.join(' ')]});
   }
   db.exec('COMMIT');
   if(db.selectValue('SELECT count(*) FROM records')!==input.rows.length||db.selectValue('SELECT count(*) FROM lexical')!==input.rows.length)throw new Error('INDEX_INVALID');
   return {action:'build',count:input.rows.length};
  }
  if(db.selectValue('SELECT count(*) FROM records')!==input.count||db.selectValue('SELECT count(*) FROM lexical')!==input.count)throw new Error('INDEX_INVALID');
  const rows:{id:string;score:number}[]=[];
  const match=ftsQuery(input.query);
  if(match)db.exec({sql:'SELECT id,-bm25(lexical) AS score FROM lexical WHERE lexical MATCH ? ORDER BY score DESC,id LIMIT ?',bind:[match,input.limit],rowMode:'object',callback:row=>{
   check();const value=row as {id:unknown;score:unknown};
   if(typeof value.id!=='string'||typeof value.score!=='number'||!Number.isFinite(value.score))throw new Error('INVALID_RESULT');
   rows.push({id:value.id,score:value.score});
  }});
  return {action:'search',rows};
 }finally{db.close();}
});
