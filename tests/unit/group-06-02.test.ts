import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { authenticatedData } from '../../src/core/crypto/aad';
import type { EnvelopeIdentity } from '../../src/core/crypto/aad';
import { VaultCipher,openEnvelope } from '../../src/core/crypto/envelope';
import { sealBlob,openBlob } from '../../src/core/crypto/blob-envelope';
import type { VaultKeys } from '../../src/core/crypto/keys';

beforeEach(()=>vi.stubGlobal('isSecureContext',true));
afterEach(()=>vi.unstubAllGlobals());
const id=(n:number)=>'a0000000-0000-4000-8000-'+String(n).padStart(12,'0');
const record:EnvelopeIdentity={version:1,purpose:'record',namespace:id(1),tier:'VAULT',id:id(2),revision:1,
  schemaVersion:1,keyId:id(3),manifestId:null,chunkIndex:null,chunkCount:null};
const ctx=()=>({profileId:id(4),policyEpoch:0,signal:new AbortController().signal});
const key=()=>crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt']);

describe('authenticated envelopes',()=>{
  it('binds the trusted pointer, uses fresh IVs and reserves every invocation',async()=>{
    const reserve=vi.fn(async()=>undefined);
    const cipher=new VaultCipher({reserve} as unknown as VaultKeys), k=await key(), c=ctx(), bytes=new Uint8Array([1,2,3]);
    const a=await cipher.seal(c,k,record,bytes), b=await cipher.seal(c,k,record,bytes);
    expect(a.iv).not.toBe(b.iv);expect(reserve).toHaveBeenCalledTimes(2);
    expect(await openEnvelope(k,record,a,c.signal)).toEqual(bytes);
    await expect(openEnvelope(k,{...record,revision:2},a,c.signal)).rejects.toThrow();
    await expect(openEnvelope(k,record,{...a,extra:'data'},c.signal)).rejects.toThrow();
    await expect(openEnvelope(k,record,{...a,iv:a.iv+'='},c.signal)).rejects.toThrow();
    expect(authenticatedData(record)).not.toEqual(authenticatedData({...record,namespace:id(5)}));
  });
  it('never encrypts when the durable budget denies the reservation',async()=>{
    const cipher=new VaultCipher({reserve:vi.fn(async()=>{throw new Error('QUOTA');})} as unknown as VaultKeys);
    await expect(cipher.seal(ctx(),await key(),record,new Uint8Array([1]))).rejects.toThrow('QUOTA');
  });
  it('authenticates all chunks before returning any plaintext',async()=>{
    const cipher=new VaultCipher({reserve:vi.fn(async()=>undefined)} as unknown as VaultKeys),k=await key(),c=ctx();
    const base={version:record.version,namespace:record.namespace,tier:record.tier,id:record.id,
      revision:record.revision,schemaVersion:record.schemaVersion,keyId:record.keyId};
    const bytes=new Uint8Array(300000).fill(7),sealed=await sealBlob(cipher,c,k,base,bytes);
    expect(await openBlob(k,base,sealed.manifestId,sealed.chunkCount,sealed,c.signal)).toEqual(bytes);
    await expect(openBlob(k,base,sealed.manifestId,sealed.chunkCount,{...sealed,chunks:[...sealed.chunks].reverse()},c.signal)).rejects.toThrow();
    await expect(openBlob(k,base,sealed.manifestId,sealed.chunkCount,{...sealed,chunks:sealed.chunks.slice(1)},c.signal)).rejects.toThrow();
  });
});
