import { identity } from '../contracts/domain';
import type { KnowledgeDb } from './db';
import { CHUNK_BYTES,assertBlobSize } from './blob-journal';

async function opfsDirectory(profileId:string,create:boolean) {
 identity.parse(profileId);
 const root=await navigator.storage.getDirectory();
 const base=await root.getDirectoryHandle('vaultlens-blobs',{create});
 return base.getDirectoryHandle(profileId,{create});
}
export async function probeOpfs():Promise<boolean>{
 if(!globalThis.isSecureContext||!navigator.storage?.getDirectory)return false;
 const name='vaultlens-probe-'+crypto.randomUUID();
 let root:FileSystemDirectoryHandle|undefined;
 let ok=false;
 try{
  root=await navigator.storage.getDirectory();
  const file=await root.getFileHandle(name,{create:true});
  const writer=await file.createWritable();
  try{await writer.write(new Uint8Array([17,29]));await writer.close();}
  catch(error){await writer.abort().catch(()=>{});throw error;}
  const bytes=new Uint8Array(await (await file.getFile()).arrayBuffer());
  ok=bytes.length===2&&bytes[0]===17&&bytes[1]===29;
 }catch{ok=false;}
 finally{if(root)try{await root.removeEntry(name);}catch{ok=false;}}
 return ok;
}
export async function writeBlob(db:KnowledgeDb,backend:'idb'|'opfs',profileId:string,id:string,bytes:Uint8Array){
 identity.parse(profileId);identity.parse(id);assertBlobSize(bytes.length);
 if(backend==='idb'){
  const chunks:{profileId:string;id:string;offset:number;bytes:Uint8Array}[]=[];
  for(let offset=0;offset<bytes.length;offset+=CHUNK_BYTES)chunks.push({profileId,id,offset,bytes:bytes.slice(offset,offset+CHUNK_BYTES)});
  await db.transaction('rw',db.blobChunks,()=>db.blobChunks.bulkAdd(chunks));
 }else{
  const dir=await opfsDirectory(profileId,true);
  const file=await dir.getFileHandle(id,{create:true});
  const writer=await file.createWritable();
  try{await writer.write(new Uint8Array(bytes));await writer.close();}
  catch(error){await writer.abort().catch(()=>{});throw error;}
 }
}
export async function readBlob(db:KnowledgeDb,backend:'idb'|'opfs',profileId:string,id:string,length:number):Promise<Uint8Array>{
 identity.parse(profileId);identity.parse(id);assertBlobSize(length);
 if(backend==='opfs'){
  const dir=await opfsDirectory(profileId,false);
  const file=await (await dir.getFileHandle(id)).getFile();
  if(file.size!==length)throw new Error('BLOB_DAMAGED');
  return new Uint8Array(await file.arrayBuffer());
 }
 const chunks=await db.blobChunks.where('[profileId+id]').equals([profileId,id]).toArray();
 chunks.sort((a,b)=>a.offset-b.offset);
 const bytes=new Uint8Array(length);let offset=0;
 for(const chunk of chunks){
  if(chunk.offset!==offset||chunk.bytes.length<1||chunk.bytes.length>CHUNK_BYTES||offset+chunk.bytes.length>length)throw new Error('BLOB_DAMAGED');
  bytes.set(chunk.bytes,offset);offset+=chunk.bytes.length;
 }
 if(offset!==length)throw new Error('BLOB_DAMAGED');
 return bytes;
}
export async function removeBlob(db:KnowledgeDb,backend:'idb'|'opfs',profileId:string,id:string){
 identity.parse(profileId);identity.parse(id);
 if(backend==='idb')await db.blobChunks.where('[profileId+id]').equals([profileId,id]).delete();
 else try{await (await opfsDirectory(profileId,false)).removeEntry(id);}
 catch(error){if(!(error instanceof DOMException)||error.name!=='NotFoundError')throw error;}
}
