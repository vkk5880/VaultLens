// @vitest-environment node
import {validateArchiveGraph,rebindArchiveRecord} from '../../src/core/storage/archive-graph';
import {normalRecord} from '../../src/core/storage/schema';
import {encodePortableTombstone,parsePortableTombstone,portableDeletionTier} from '../../src/core/storage/backup-tombstones';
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

const note=(id:string=crypto.randomUUID(),profileId:string=crypto.randomUUID(),title='Example')=>normalRecord.parse({metadata:{schemaVersion:1,id,profileId,revision:1,kind:'note',policy:{storage:'NORMAL',egress:'CIPHERTEXT_ONLY',sync:'CIPHERTEXT_OPT_IN',version:1},createdAt:'2025-01-01T00:00:00.000Z',updatedAt:'2025-01-01T00:00:00.000Z',state:'active',origin:'captured',lineage:[]},payload:{title,tags:[],capturedAt:'2025-01-01T00:00:00.000Z',mime:null,hash:null,fields:{text:title}}});
describe('closed archive provenance and deletion markers',()=>{
 it('requires exact source records and rebinds restored lineage with private policy',()=>{
  const parent=note(),child=note(crypto.randomUUID(),parent.metadata.profileId);
  const derived=normalRecord.parse({...child,metadata:{...child.metadata,origin:'derived',lineage:[{id:parent.metadata.id,profileId:parent.metadata.profileId,revision:1,policyVersion:1}]}});
  const group=(value:typeof parent)=>({value,history:[]});
  expect(()=>validateArchiveGraph([group(derived)])).toThrow();
  expect(()=>validateArchiveGraph([group(parent),group(derived)])).not.toThrow();
  const profile=crypto.randomUUID(),rebound=rebindArchiveRecord(derived,profile);
  expect(rebound.metadata.lineage[0]?.profileId).toBe(profile);
  expect(rebound.metadata.policy.egress).toBe('NEVER');
  expect(rebound.metadata.policy.sync).toBe('NEVER');
 });
 it('authenticates deletion markers and refuses mismatched identity or ineligible policy',async()=>{
  const value=note(),m=value.metadata;
  expect(portableDeletionTier(m)).toBe('NORMAL');
  expect(portableDeletionTier({...m,policy:{...m.policy,egress:'NEVER',sync:'NEVER'}})).toBeUndefined();
  const row={id:m.id,profileId:m.profileId,operationId:crypto.randomUUID(),revision:2,kind:'delete' as const,state:'CLEANED' as const,backupTier:'NORMAL' as const};
  const entry=encodePortableTombstone(row,'NORMAL'),r={...request(),entries:[entry]};
  const result=await verifyBackup(await createBackup(r),r.password,r.namespace,r.tier,r.current);
  const verified=result.entries[0]!;
  expect(parsePortableTombstone(verified.metadata,verified.bytes)).toEqual({version:1,id:m.id,revision:2,tombstone:true});
  expect(()=>parsePortableTombstone({...verified.metadata,revision:3},verified.bytes)).toThrow();
  expect(()=>encodePortableTombstone({...row,state:'FENCED'},'NORMAL')).toThrow();
 },20000);
});
