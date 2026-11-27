import {z} from 'zod';
import {identity,revision} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import type {BlobManifest} from '../storage/schema';
import {digestBytes} from '../storage/transactions';
import {CHUNK_BYTES} from '../storage/blob-journal';
import {ciphertextEnvelope} from './envelope';
import type {VaultCipher} from './envelope';
import type {VaultAccess} from './vault-session';
import {sealBlob,openBlob,MAX_VAULT_BLOB_BYTES} from './blob-envelope';

export const MAX_VAULT_BLOB_ENCODED=22*1024*1024;
const MAX_ENCODED=MAX_VAULT_BLOB_ENCODED;
const PROFILE_BUDGET=64*1024*1024;
export const vaultAttachment=z.object({id:identity,sourceId:identity,revision,manifestId:identity,
 chunkCount:z.number().int().min(1).max(60)}).strict();
export type VaultAttachment=z.infer<typeof vaultAttachment>;
const sealedSchema=z.object({manifestId:identity,chunkCount:z.number().int().min(1).max(60),
 manifest:ciphertextEnvelope,chunks:z.array(ciphertextEnvelope).min(1).max(60)}).strict();
const base=(access:VaultAccess,id:string,rev:number)=>({version:1 as const,namespace:access.namespace,tier:'VAULT' as const,
 id,revision:rev,schemaVersion:1 as const,keyId:access.keyId});
export interface PreparedVaultBlob{pointer:VaultAttachment;manifest:BlobManifest;encoded:Uint8Array<ArrayBuffer>;plainDigest:string}
export async function prepareVaultBlob(cipher:VaultCipher,access:VaultAccess,recordId:string,sourceId:string,rev:number,
 bytes:Uint8Array):Promise<PreparedVaultBlob>{
 identity.parse(recordId);identity.parse(sourceId);revision.parse(rev);
 if(access.signal.aborted||!bytes.length||bytes.length>MAX_VAULT_BLOB_BYTES)throw new Error('POLICY_DENIED');
 const id=crypto.randomUUID(),plainDigest=await digestBytes(bytes);
 const sealed=await sealBlob(cipher,access,access.key,base(access,id,rev),bytes);
 const pointer=vaultAttachment.parse({id,sourceId,revision:rev,manifestId:sealed.manifestId,chunkCount:sealed.chunkCount});
 const verified=await openBlob(access.key,base(access,id,rev),pointer.manifestId,pointer.chunkCount,sealed,access.signal);
 try{if(await digestBytes(verified)!==plainDigest)throw new Error('BLOB_DAMAGED');}finally{verified.fill(0);}
 const encoded=new TextEncoder().encode(JSON.stringify(sealed));
 if(encoded.length>MAX_ENCODED||access.signal.aborted){encoded.fill(0);throw new Error('QUOTA');}
 const checksum=await digestBytes(encoded);
 return {pointer,encoded,plainDigest,manifest:{profileId:access.profileId,id,recordId,revision:rev,backend:'idb',
  bytes:encoded.length,checksum,state:'COMMITTED',partition:'VAULT'}};
}
/** Call only in the same IDB transaction as the encrypted record or transition pointer. */
export async function commitVaultBlob(db:KnowledgeDb,prepared:PreparedVaultBlob){
 const {manifest,encoded}=prepared;
 if(encoded.length!==manifest.bytes||manifest.partition!=='VAULT'||manifest.backend!=='idb'||encoded.length>MAX_ENCODED)
  throw new Error('INVALID_INPUT');
 const manifests=await db.blobManifest.where('profileId').equals(manifest.profileId).toArray();
 if(manifests.reduce((n,m)=>n+m.bytes,0)+encoded.length>PROFILE_BUDGET)throw new Error('STORAGE_FULL');
 const chunks=[];
 for(let offset=0;offset<encoded.length;offset+=CHUNK_BYTES)chunks.push({profileId:manifest.profileId,id:manifest.id,
  offset,bytes:encoded.slice(offset,offset+CHUNK_BYTES)});
 await db.blobManifest.add(manifest);await db.blobChunks.bulkAdd(chunks);
}
export async function readVaultBlobEncoded(db:KnowledgeDb,access:VaultAccess,recordId:string,input:VaultAttachment){
 const pointer=vaultAttachment.parse(input);
 const m=await db.blobManifest.get([access.profileId,pointer.id]);
 if(!m||m.recordId!==recordId||m.revision!==pointer.revision||m.partition!=='VAULT'||m.backend!=='idb'||
  m.state!=='COMMITTED'||m.bytes<1||m.bytes>MAX_ENCODED||access.signal.aborted)throw new Error('POLICY_DENIED');
 const chunks=await db.blobChunks.where('[profileId+id]').equals([access.profileId,pointer.id]).limit(90).toArray();
 chunks.sort((a,b)=>a.offset-b.offset);
 const encoded=new Uint8Array(m.bytes);let offset=0;
 try{
  for(const c of chunks){
   if(c.offset!==offset||!c.bytes.length||c.bytes.length>CHUNK_BYTES||offset+c.bytes.length>encoded.length)
    throw new Error('BLOB_DAMAGED');
   encoded.set(c.bytes,offset);offset+=c.bytes.length;
  }
  if(offset!==encoded.length||await digestBytes(encoded)!==m.checksum||access.signal.aborted)throw new Error('BLOB_DAMAGED');
  return encoded;
 }catch(e){encoded.fill(0);throw e;}
}
export async function decryptVaultBlobEncoded(access:VaultAccess,input:VaultAttachment,encoded:Uint8Array){
 const pointer=vaultAttachment.parse(input);
 if(!encoded.length||encoded.length>MAX_ENCODED||access.signal.aborted)throw new Error('POLICY_DENIED');
 const sealed=sealedSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(encoded)));
 return openBlob(access.key,base(access,pointer.id,pointer.revision),pointer.manifestId,pointer.chunkCount,sealed,access.signal);
}
export async function readVaultBlob(db:KnowledgeDb,access:VaultAccess,recordId:string,pointer:VaultAttachment){
 const encoded=await readVaultBlobEncoded(db,access,recordId,pointer);
 try{return await decryptVaultBlobEncoded(access,pointer,encoded);}finally{encoded.fill(0);}
}
