import {identity,revision} from '../contracts/domain';
import type {Policy} from '../contracts/domain';
import {permits} from '../policy/classification';
import type {PolicyScope} from '../policy/classification';
import {createKeyEnvelope,unlockKeyEnvelope} from '../crypto/key-envelope';
import type {KeyEnvelope} from '../crypto/key-envelope';
import {encodeBytes,webCrypto} from '../crypto/kdf';
import {digestBytes} from './transactions';
import {BACKUP_MAGIC,MAX_BACKUP_BYTES,MAX_BACKUP_ENTRIES,MAX_BACKUP_ENTRY,backupAad,backupEncrypt,
  backupHeader,backupManifest,jsonBytes,lengthPrefix} from './backup-format';
import type {BackupEntry} from './backup-format';

export interface BackupInput {
  id:string; revision:number; kind:BackupEntry['kind']; bytes:Uint8Array;
  policy:Policy; secret:boolean;
}
export interface BackupRequest {
  namespace:string; tier:'NORMAL'|'VAULT'; password:string; entries:readonly BackupInput[];
  vaultRecovery:KeyEnvelope|null; scope:PolicyScope; current():boolean; allowSecretBackup:boolean;
}
/** Produces an in-memory encrypted artifact only. Canonical snapshot and final export admission are host-owned. */
export async function createBackup(request:BackupRequest):Promise<Blob>{
  const {namespace,tier,password,current}=request;
  identity.parse(namespace);
  if(!current()||!['NORMAL','VAULT'].includes(tier)||request.entries.length<1||request.entries.length>MAX_BACKUP_ENTRIES)
    throw new Error('POLICY_DENIED');
  let total=0;
  const seen=new Set<string>();
  for(const e of request.entries){
    identity.parse(e.id);revision.parse(e.revision);
    if(seen.has(e.id)||!['record','blob','tombstone'].includes(e.kind)||e.bytes.length>MAX_BACKUP_ENTRY||
      e.policy.storage!==tier||!permits(e.policy,e.secret,'ciphertext-backup',request.scope)||
      (e.secret&&request.allowSecretBackup!==true))throw new Error('POLICY_DENIED');
    seen.add(e.id);total+=e.bytes.length+16;
    if(total>MAX_BACKUP_BYTES-1024*1024)throw new Error('QUOTA');
  }
  const copies=request.entries.map(e=>({id:e.id,revision:e.revision,kind:e.kind,bytes:new Uint8Array(e.bytes)}));
  const recovery=request.vaultRecovery?structuredClone(request.vaultRecovery):null;
  const randomIv=()=>encodeBytes(webCrypto().getRandomValues(new Uint8Array(12)));
  try{
    const envelope=await createKeyEnvelope(password,namespace);
    const key=await unlockKeyEnvelope(password,envelope,namespace,envelope.keyId);
    const identity={version:1 as const,namespace,tier,keyId:envelope.keyId};
    const entries:BackupEntry[]=[],sealed:Uint8Array<ArrayBuffer>[]=[];
    for(const [index,e] of copies.entries()){
      if(!current())throw new Error('STALE_OPERATION');
      const entry:BackupEntry={id:e.id,revision:e.revision,kind:e.kind,bytes:e.bytes.length,digest:await digestBytes(e.bytes),iv:randomIv()};
      entries.push(entry);
      sealed.push(await backupEncrypt(key,entry.iv,backupAad(identity,entry,index),e.bytes));
    }
    const manifest=backupManifest.parse({...identity,entries,vaultRecovery:recovery});
    const plain=jsonBytes(manifest),manifestIv=randomIv();
    let encrypted:Uint8Array<ArrayBuffer>;
    try{encrypted=await backupEncrypt(key,manifestIv,backupAad(identity),plain);}
    finally{plain.fill(0);}
    const header=jsonBytes(backupHeader.parse({version:1,namespace,tier,key:envelope,manifestIv,manifestBytes:encrypted.length}));
    const output=new Blob([BACKUP_MAGIC,lengthPrefix(header.length),header,encrypted,...sealed],
      {type:'application/octet-stream'});
    if(output.size>MAX_BACKUP_BYTES||!current())throw new Error('STALE_OPERATION');
    return output;
  }finally{for(const e of copies)e.bytes.fill(0);}
}
