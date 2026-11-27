import {z} from 'zod';
import {identity,revision} from '../contracts/domain';
import {keyEnvelope} from '../crypto/key-envelope';
import {decodeBytes,webCrypto} from '../crypto/kdf';

export const MAX_BACKUP_BYTES=100*1024*1024;
export const MAX_BACKUP_ENTRY=15*1024*1024;
export const MAX_BACKUP_ENTRIES=1000;
export const BACKUP_MAGIC=new TextEncoder().encode('VLBAK001');
export const backupEntry=z.object({id:identity,revision,kind:z.enum(['record','blob','tombstone']),
  bytes:z.number().int().min(0).max(MAX_BACKUP_ENTRY),digest:z.string().regex(/^[a-f0-9]{64}$/),
  iv:z.string().length(16)}).strict();
export type BackupEntry=z.infer<typeof backupEntry>;
export const backupHeader=z.object({version:z.literal(1),namespace:identity,tier:z.enum(['NORMAL','VAULT']),
  key:keyEnvelope,manifestIv:z.string().length(16),manifestBytes:z.number().int().min(16).max(512*1024)}).strict()
  .refine(v=>v.key.namespace===v.namespace);
export type BackupHeader=z.infer<typeof backupHeader>;
export const backupManifest=z.object({version:z.literal(1),namespace:identity,tier:z.enum(['NORMAL','VAULT']),
  keyId:identity,entries:z.array(backupEntry).min(1).max(MAX_BACKUP_ENTRIES),vaultRecovery:keyEnvelope.nullable()}).strict()
  .refine(v=>new Set(v.entries.map(e=>e.id)).size===v.entries.length&&
    (v.tier==='NORMAL'?v.vaultRecovery===null:v.vaultRecovery?.namespace===v.namespace)&&
    v.entries.reduce((n,e)=>n+e.bytes+16,0)<=MAX_BACKUP_BYTES);
export type BackupManifest=z.infer<typeof backupManifest>;
type Identity=Pick<BackupHeader,'version'|'namespace'|'tier'> & {keyId:string};
export function backupAad(v:Identity,entry?:BackupEntry,index?:number):Uint8Array<ArrayBuffer>{
  return new TextEncoder().encode(JSON.stringify([v.version,entry?'backup-entry':'backup-manifest',v.namespace,v.tier,v.keyId,
    entry?[index,entry.id,entry.revision,entry.kind,entry.bytes,entry.digest]:null]));
}
export function jsonBytes(input:unknown){return new TextEncoder().encode(JSON.stringify(input));}
export function parseCanonicalJson(bytes:Uint8Array){
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),value:unknown=JSON.parse(text);
  if(JSON.stringify(value)!==text)throw new Error('INVALID_INPUT');
  return value;
}
export function lengthPrefix(bytes:number){
  if(!Number.isSafeInteger(bytes)||bytes<0||bytes>MAX_BACKUP_BYTES)throw new Error('INVALID_INPUT');
  const result=new Uint8Array(4);new DataView(result.buffer).setUint32(0,bytes);return result;
}
export async function backupEncrypt(key:CryptoKey,iv:string,aad:Uint8Array<ArrayBuffer>,bytes:Uint8Array<ArrayBuffer>){
  return new Uint8Array(await webCrypto().subtle.encrypt({name:'AES-GCM',iv:decodeBytes(iv,12,12),
    additionalData:aad,tagLength:128},key,bytes));
}
export async function backupDecrypt(key:CryptoKey,iv:string,aad:Uint8Array<ArrayBuffer>,bytes:Uint8Array<ArrayBuffer>){
  return new Uint8Array(await webCrypto().subtle.decrypt({name:'AES-GCM',iv:decodeBytes(iv,12,12),
    additionalData:aad,tagLength:128},key,bytes));
}
