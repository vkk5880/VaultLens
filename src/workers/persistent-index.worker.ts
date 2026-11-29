import sqlite3InitModule from '@sqlite.org/sqlite-wasm';
import {serveWorker} from '../core/contracts/worker-codec';
import {generationCodec} from '../core/knowledge/persistent-index-codec';
import {ftsQuery,INDEX_VERSION} from '../core/knowledge/index-schema';

const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
serveWorker(endpoint,generationCodec,async(input,context)=>{
 const check=()=>{if(context.signal.aborted||performance.now()>=context.deadline)throw new Error('CANCELLED');};
 check();
 const file='vaultlens-index-'+input.generation+'.sqlite3';
 if(input.action==='remove'){
  if(typeof navigator==='undefined'||!navigator.storage?.getDirectory)throw new Error('INDEX_UNAVAILABLE');
  const directory=await navigator.storage.getDirectory();
  for(const suffix of ['', '-journal','-wal','-shm']){
   check();
   try{await directory.removeEntry(file+suffix);}catch(e){if(!(e instanceof DOMException)||e.name!=='NotFoundError')throw e;}
   try{await directory.getFileHandle(file+suffix);throw new Error('INDEX_CLEANUP_PENDING');}
   catch(e){if(!(e instanceof DOMException)||e.name!=='NotFoundError')throw e;}
  }
  return {action:'remove' as const,removed:true as const};
 }
 const sqlite=await sqlite3InitModule({print:()=>{},printErr:()=>{}});
 check();
 if(!sqlite.oo1.OpfsDb)throw new Error('INDEX_UNAVAILABLE');
 const db=new sqlite.oo1.OpfsDb('/'+file,input.action==='build'?'c':'r');
 try{
  if(input.action==='build'){
   db.exec('PRAGMA foreign_keys=ON');
   db.exec('CREATE TABLE generation_meta(profileId TEXT NOT NULL, policyEpoch INTEGER NOT NULL, scopeHash TEXT NOT NULL, version INTEGER NOT NULL)');
   db.exec('CREATE TABLE records(id TEXT PRIMARY KEY, revision INTEGER NOT NULL, policyVersion INTEGER NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, updatedAt TEXT NOT NULL, effectiveFrom TEXT, effectiveTo TEXT)');
   db.exec('CREATE INDEX records_kind_updated ON records(kind,updatedAt)');
   db.exec('CREATE INDEX records_effective ON records(effectiveFrom,effectiveTo)');
   db.exec('CREATE TABLE tags(recordId TEXT NOT NULL REFERENCES records(id), tag TEXT NOT NULL, PRIMARY KEY(recordId,tag))');
   db.exec('CREATE INDEX tags_value ON tags(tag,recordId)');
   db.exec('CREATE TABLE fields(recordId TEXT NOT NULL REFERENCES records(id),name TEXT NOT NULL,type TEXT NOT NULL,textValue TEXT,intValue INTEGER,zone TEXT,currency TEXT,PRIMARY KEY(recordId,name))');
   db.exec('CREATE INDEX fields_text ON fields(name,textValue,zone)');
   db.exec('CREATE INDEX fields_int ON fields(name,intValue,currency)');
   db.exec('CREATE TABLE aliases(recordId TEXT NOT NULL REFERENCES records(id),value TEXT NOT NULL,PRIMARY KEY(recordId,value))');
   db.exec('CREATE INDEX aliases_value ON aliases(value,recordId)');
   db.exec('CREATE TABLE entities(recordId TEXT NOT NULL REFERENCES records(id),type TEXT NOT NULL,value TEXT NOT NULL,PRIMARY KEY(recordId,type,value))');
   db.exec('CREATE INDEX entities_value ON entities(type,value)');
   db.exec('CREATE TABLE edges(recordId TEXT NOT NULL REFERENCES records(id),sourceId TEXT NOT NULL REFERENCES records(id),sourceRevision INTEGER NOT NULL,policyVersion INTEGER NOT NULL,PRIMARY KEY(recordId,sourceId))');
   db.exec('CREATE INDEX edges_source ON edges(sourceId,sourceRevision)');
   db.exec('CREATE TABLE chunks(id TEXT PRIMARY KEY,recordId TEXT NOT NULL REFERENCES records(id),parserVersion INTEGER NOT NULL,body TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,page INTEGER)');
   db.exec('CREATE INDEX chunks_record ON chunks(recordId,page,start)');
   db.exec('CREATE VIRTUAL TABLE lexical USING fts5(id UNINDEXED,title,body,tags,tokenize="unicode61 remove_diacritics 0")');
   db.exec('BEGIN');
   db.exec({sql:'INSERT INTO generation_meta VALUES(?,?,?,?)',bind:[input.profileId,input.policyEpoch,input.scopeHash,INDEX_VERSION]});
   for(const row of input.rows){
    check();
    if(row.profileId!==input.profileId)throw new Error('POLICY_DENIED');
    db.exec({sql:'INSERT INTO records VALUES(?,?,?,?,?,?,?,?,?)',bind:[row.id,row.revision,row.policyVersion,row.kind,row.title,row.body,row.updatedAt,row.effectiveFrom,row.effectiveTo]});
   }
   for(const row of input.rows){
    check();
    for(const field of row.fields){
     const text=field.type==='text'?field.value:field.type==='date'?field.value.date:null;
     const integer=field.type==='integer'?field.value:field.type==='boolean'?Number(field.value):field.type==='money'?field.value.minor:null;
     db.exec({sql:'INSERT INTO fields VALUES(?,?,?,?,?,?,?)',bind:[row.id,field.name,field.type,text,integer,field.type==='date'?field.value.zone:null,field.type==='money'?field.value.currency:null]});
    }
    for(const alias of row.aliases)db.exec({sql:'INSERT INTO aliases VALUES(?,?)',bind:[row.id,alias]});
    for(const entity of row.entities)db.exec({sql:'INSERT INTO entities VALUES(?,?,?)',bind:[row.id,entity.type,entity.value]});
    for(const edge of row.edges)db.exec({sql:'INSERT INTO edges VALUES(?,?,?,?)',bind:[row.id,edge.sourceId,edge.sourceRevision,edge.policyVersion]});
    for(const chunk of row.chunks){
     check();db.exec({sql:'INSERT INTO chunks VALUES(?,?,?,?,?,?,?)',bind:[chunk.id,row.id,chunk.parserVersion,chunk.text,chunk.start,chunk.end,chunk.page??null]});
    }
    for(const tag of new Set(row.tags))db.exec({sql:'INSERT INTO tags VALUES(?,?)',bind:[row.id,tag]});
    db.exec({sql:'INSERT INTO lexical VALUES(?,?,?,?)',bind:[row.id,row.title,row.body,row.tags.join(' ')]});
   }
   if(db.selectValue('SELECT count(*) FROM edges e JOIN records r ON r.id=e.sourceId WHERE e.sourceRevision<>r.revision OR e.policyVersion<>r.policyVersion')!==0)throw new Error('INDEX_INVALID');
   db.exec('COMMIT');
   if(db.selectValue('SELECT count(*) FROM records')!==input.rows.length||db.selectValue('SELECT count(*) FROM lexical')!==input.rows.length||
     db.selectValue('SELECT count(*) FROM chunks')!==input.rows.reduce((sum,row)=>sum+row.chunks.length,0))throw new Error('INDEX_INVALID');
   return {action:'build' as const,count:input.rows.length};
  }
  if(db.selectValue('SELECT count(*) FROM generation_meta WHERE profileId=? AND policyEpoch=? AND scopeHash=? AND version=?',[input.profileId,input.policyEpoch,input.scopeHash,INDEX_VERSION])!==1)throw new Error('INDEX_INVALID');
  if(db.selectValue('SELECT count(*) FROM records')!==input.count||db.selectValue('SELECT count(*) FROM lexical')!==input.count)throw new Error('INDEX_INVALID');
  const rows:{id:string;score:number}[]=[];
  const match=ftsQuery(input.query);
  if(match)db.exec({sql:'SELECT id,-bm25(lexical) AS score FROM lexical WHERE lexical MATCH ? ORDER BY score DESC,id LIMIT ?',bind:[match,input.limit],rowMode:'object',callback:row=>{
   check();const value=row as {id:unknown;score:unknown};
   if(typeof value.id!=='string'||typeof value.score!=='number'||!Number.isFinite(value.score))throw new Error('INVALID_RESULT');
   rows.push({id:value.id,score:value.score});
  }});
  return {action:'search' as const,rows};
 }finally{db.close();}
});
