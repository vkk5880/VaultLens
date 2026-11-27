import { z } from 'zod';
import { identity } from '../contracts/domain';
import { digestBytes } from '../storage/transactions';
import { openEnvelope, VaultCipher } from './envelope';
import type { CiphertextEnvelope, EncryptionContext } from './envelope';
import type { EnvelopeIdentity } from './aad';
import { webCrypto } from './kdf';

const CHUNK = 256 * 1024;
export const MAX_VAULT_BLOB_BYTES = 15 * 1024 * 1024;
const manifestSchema = z.object({
  bytes: z.number().int().min(1).max(MAX_VAULT_BLOB_BYTES),
  chunks: z.array(z.object({ index:z.number().int().min(0).max(63), bytes:z.number().int().min(1).max(CHUNK),
    digest:z.string().regex(/^[a-f0-9]{64}$/) }).strict()).min(1).max(60),
}).strict().refine(v => v.chunks.every((c,i) => c.index === i && (i === v.chunks.length - 1 || c.bytes === CHUNK)) &&
  v.chunks.reduce((sum,c) => sum+c.bytes,0) === v.bytes);

type BlobIdentity = Omit<EnvelopeIdentity,'purpose'|'manifestId'|'chunkIndex'|'chunkCount'>;
export interface SealedBlob {
  manifestId:string; chunkCount:number; manifest:CiphertextEnvelope; chunks:CiphertextEnvelope[];
}
const pointer = (base:BlobIdentity, manifestId:string, chunkCount:number, index:number|null):EnvelopeIdentity => ({
  ...base, purpose:index===null?'blob-manifest':'blob-chunk', manifestId, chunkIndex:index, chunkCount,
});
export async function sealBlob(cipher:VaultCipher, ctx:EncryptionContext, key:CryptoKey, base:BlobIdentity, bytes:Uint8Array):Promise<SealedBlob> {
  if (!bytes.length || bytes.length>MAX_VAULT_BLOB_BYTES) throw new Error('INVALID_INPUT');
  const copy=new Uint8Array(bytes), manifestId=webCrypto().randomUUID(), chunkCount=Math.ceil(copy.length/CHUNK);
  const chunks:CiphertextEnvelope[]=[], entries:z.infer<typeof manifestSchema>['chunks']=[];
  try {
    for(let index=0;index<chunkCount;index++){
      const part=copy.subarray(index*CHUNK,Math.min(copy.length,(index+1)*CHUNK));
      entries.push({index,bytes:part.length,digest:await digestBytes(part)});
      chunks.push(await cipher.seal(ctx,key,pointer(base,manifestId,chunkCount,index),part));
    }
    const data=new TextEncoder().encode(JSON.stringify({bytes:copy.length,chunks:entries}));
    try {
      const manifest=await cipher.seal(ctx,key,pointer(base,manifestId,chunkCount,null),data);
      return {manifestId,chunkCount,manifest,chunks};
    } finally { data.fill(0); }
  } finally { copy.fill(0); }
}
export async function openBlob(key:CryptoKey, base:BlobIdentity, expectedManifestId:string, expectedCount:number,
    sealed:SealedBlob, signal:AbortSignal):Promise<Uint8Array<ArrayBuffer>> {
  identity.parse(expectedManifestId);
  if(!Number.isInteger(expectedCount)||expectedCount<1||expectedCount>60||sealed.manifestId!==expectedManifestId||
      sealed.chunkCount!==expectedCount||sealed.chunks.length!==expectedCount)throw new Error('POLICY_DENIED');
  const manifestBytes=await openEnvelope(key,pointer(base,expectedManifestId,expectedCount,null),sealed.manifest,signal);
  let manifest:z.infer<typeof manifestSchema>;
  try{manifest=manifestSchema.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(manifestBytes)));}
  finally{manifestBytes.fill(0);}
  if(manifest.chunks.length!==expectedCount)throw new Error('POLICY_DENIED');
  const output=new Uint8Array(manifest.bytes);
  let offset=0;
  try{
    for(const entry of manifest.chunks){
      const part=await openEnvelope(key,pointer(base,expectedManifestId,expectedCount,entry.index),sealed.chunks[entry.index],signal);
      try{
        if(part.length!==entry.bytes||await digestBytes(part)!==entry.digest||signal.aborted)throw new Error('POLICY_DENIED');
        output.set(part,offset);offset+=part.length;
      }finally{part.fill(0);}
    }
    if(signal.aborted)throw new Error('STALE_OPERATION');
    return output;
  }catch{output.fill(0);throw new Error('POLICY_DENIED');}
}
