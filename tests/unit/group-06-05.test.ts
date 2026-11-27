import {backupRevisions} from '../../src/core/storage/backup-export';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createBackup} from '../../src/core/storage/backup';
import {verifyBackup} from '../../src/core/storage/restore';
import type {BackupRequest} from '../../src/core/storage/backup';
beforeEach(()=>vi.stubGlobal('isSecureContext',true));
afterEach(()=>vi.unstubAllGlobals());
const request=():BackupRequest=>({namespace:crypto.randomUUID(),tier:'NORMAL',password:'backup recovery passphrase',
  vaultRecovery:null,allowSecretBackup:false,current:()=>true,scope:{strict:'ONLINE_ALLOWED',vaultUnlocked:false,
    humanConfirmed:true,chatLocalOnly:true,publicReviewed:false,capabilityVerified:true,ciphertextVerified:true,ciphertextOptIn:true},
  entries:[{id:crypto.randomUUID(),revision:1,kind:'record',bytes:new TextEncoder().encode('synthetic test entry'),
    policy:{storage:'NORMAL',egress:'CIPHERTEXT_ONLY',sync:'NEVER',version:1},secret:false}]});
describe('encrypted backup format',()=>{
  it('authenticates the entire backup, denies wrong passwords and trailing bytes',async()=>{
    const r=request(),blob=await createBackup(r);
    const verified=await verifyBackup(blob,r.password,r.namespace,r.tier,r.current);
    expect(verified.entries[0]?.bytes).toEqual(r.entries[0]?.bytes);
    await expect(verifyBackup(blob,'wrong',r.namespace,r.tier,r.current)).rejects.toThrow();
    await expect(verifyBackup(new Blob([blob,new Uint8Array([1])]),r.password,r.namespace,r.tier,r.current)).rejects.toThrow();
    const corrupt=new Uint8Array(await blob.arrayBuffer());corrupt[corrupt.length-1]=(corrupt[corrupt.length-1]??0)^1;
    await expect(verifyBackup(new Blob([corrupt]),r.password,r.namespace,r.tier,r.current)).rejects.toThrow();
  },20000);
  it('rejects strict export and duplicate IDs before encryption',async()=>{
    const r=request();
    await expect(createBackup({...r,scope:{...r.scope,strict:'STRICT_READY'}})).rejects.toThrow('POLICY_DENIED');
    await expect(createBackup({...r,entries:[...r.entries,...r.entries]})).rejects.toThrow('POLICY_DENIED');
  });
});

describe('exact backup revision selection',()=>{
 it('preserves the reviewed revision and rejects duplicates or invalid revisions',()=>{
  const id=crypto.randomUUID();
  expect(backupRevisions([{id,revision:2}]).get(id)).toBe(2);
  expect(()=>backupRevisions([{id,revision:2},{id,revision:3}])).toThrow();
  expect(()=>backupRevisions([{id,revision:0}])).toThrow();
  expect(()=>backupRevisions([])).toThrow();
 });
});
