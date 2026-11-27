import {identity} from '../contracts/domain';
import {unlockKeyEnvelope} from '../crypto/key-envelope';
import {digestBytes} from './transactions';
import {BACKUP_MAGIC,MAX_BACKUP_BYTES,backupAad,backupDecrypt,backupHeader,backupManifest,parseCanonicalJson} from './backup-format';
import type {BackupEntry,BackupManifest} from './backup-format';

export interface VerifiedBackup {
  manifest:BackupManifest;
  entries:ReadonlyArray<{metadata:BackupEntry;bytes:Uint8Array<ArrayBuffer>}>;
}
/** Verify before exposing a restore candidate. This routine never activates or mutates canonical stores. */
export async function verifyBackup(file:Blob,password:string,namespace:string,tier:'NORMAL'|'VAULT',
    current:()=>boolean):Promise<VerifiedBackup>{
  identity.parse(namespace);
  if(file.size>MAX_BACKUP_BYTES||file.size<32||!current())throw new Error('POLICY_DENIED');
  let offset=0;
  const take=async(n:number)=>{
    if(!Number.isSafeInteger(n)||n<0||offset+n>file.size||!current())throw new Error('INVALID_INPUT');
    const value=new Uint8Array(await file.slice(offset,offset+n).arrayBuffer());
    offset+=n;return value;
  };
  const entries:Array<{metadata:BackupEntry;bytes:Uint8Array<ArrayBuffer>}>=[];
  try{
    const magic=await take(BACKUP_MAGIC.length);
    if(!magic.every((b,i)=>b===BACKUP_MAGIC[i]))throw new Error('INVALID_INPUT');
    const length=new DataView((await take(4)).buffer).getUint32(0);
    if(length<1||length>8192)throw new Error('INVALID_INPUT');
    const header=backupHeader.parse(parseCanonicalJson(await take(length)));
    if(header.namespace!==namespace||header.tier!==tier)throw new Error('POLICY_DENIED');
    const key=await unlockKeyEnvelope(password,header.key,namespace,header.key.keyId);
    const binding={version:1 as const,namespace,tier,keyId:header.key.keyId};
    const plain=await backupDecrypt(key,header.manifestIv,backupAad(binding),await take(header.manifestBytes));
    let manifest:BackupManifest;
    try{manifest=backupManifest.parse(parseCanonicalJson(plain));}finally{plain.fill(0);}
    if(manifest.namespace!==namespace||manifest.tier!==tier||manifest.keyId!==binding.keyId||
        manifest.entries.reduce((n,e)=>n+e.bytes+16,offset)!==file.size)throw new Error('INVALID_INPUT');
    for(const [index,e] of manifest.entries.entries()){
      const bytes=await backupDecrypt(key,e.iv,backupAad(binding,e,index),await take(e.bytes+16));
      entries.push({metadata:e,bytes});
      if(bytes.length!==e.bytes||await digestBytes(bytes)!==e.digest||!current())throw new Error('POLICY_DENIED');
    }
    if(offset!==file.size||!current())throw new Error('STALE_OPERATION');
    return {manifest,entries};
  }catch{for(const e of entries)e.bytes.fill(0);throw new Error('POLICY_DENIED');}
}

/** Untrusted routing metadata only. Full header/manifest authentication is required before restore. */
export async function inspectBackup(file:Blob){
 if(file.size<32||file.size>MAX_BACKUP_BYTES)throw new Error('INVALID_INPUT');
 const prefix=new Uint8Array(await file.slice(0,BACKUP_MAGIC.length+4).arrayBuffer());
 if(!BACKUP_MAGIC.every((b,i)=>prefix[i]===b))throw new Error('INVALID_INPUT');
 const length=new DataView(prefix.buffer).getUint32(BACKUP_MAGIC.length);
 if(length<1||length>8192||prefix.length+length>file.size)throw new Error('INVALID_INPUT');
 const header=backupHeader.parse(parseCanonicalJson(new Uint8Array(await file.slice(prefix.length,prefix.length+length).arrayBuffer())));
 return {namespace:header.namespace,tier:header.tier};
}
