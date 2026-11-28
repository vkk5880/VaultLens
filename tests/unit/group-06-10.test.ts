import {chooseConflictRevision} from '../../src/core/sync/conflict-review';
import {normalRecord} from '../../src/core/storage/schema';
import {describe,it,expect} from 'vitest';
import {mayPruneTombstone,MIN_TOMBSTONE_AGE_MS,requiresFullResync} from '../../src/core/sync/conflicts';
describe('tombstone and generation safety',()=>{
 it('requires age and every active device acknowledgment',()=>{
  const d={active:true,generation:2,acknowledged:true};
  expect(mayPruneTombstone(0,MIN_TOMBSTONE_AGE_MS-1,2,[d],true)).toBe(false);
  expect(mayPruneTombstone(0,MIN_TOMBSTONE_AGE_MS,2,[d],false)).toBe(false);
  expect(mayPruneTombstone(0,MIN_TOMBSTONE_AGE_MS,2,[{...d,acknowledged:false}],true)).toBe(false);
  expect(mayPruneTombstone(0,MIN_TOMBSTONE_AGE_MS,2,[d],true)).toBe(true);
  expect(requiresFullResync(1,2)).toBe(true);
 });
});

const note=(id:string=crypto.randomUUID(),profileId:string=crypto.randomUUID(),title='Example')=>normalRecord.parse({metadata:{schemaVersion:1,id,profileId,revision:1,kind:'note',policy:{storage:'NORMAL',egress:'CIPHERTEXT_ONLY',sync:'CIPHERTEXT_OPT_IN',version:1},createdAt:'2025-01-01T00:00:00.000Z',updatedAt:'2025-01-01T00:00:00.000Z',state:'active',origin:'captured',lineage:[]},payload:{title,tags:[],capturedAt:'2025-01-01T00:00:00.000Z',mime:null,hash:null,fields:{text:title}}});
describe('explicit conflict merge',()=>{
 it('creates a new revision without changing identity or policy',()=>{
  const local=note(),current=note(local.metadata.id,local.metadata.profileId,'Remote'),other=note(local.metadata.id,local.metadata.profileId,'Other');
  for(const choice of ['current','other'] as const){
   const result=chooseConflictRevision(local,current,other,{kind:choice});
   expect(result.metadata.revision).toBe(2);
   expect(result.metadata.id).toBe(local.metadata.id);
   expect(result.metadata.policy).toEqual(local.metadata.policy);
   expect(result.payload.title).toBe(choice==='current'?'Remote':'Other');
  }
  expect(chooseConflictRevision(local,current,other,{kind:'manual',payload:{...local.payload,title:'Merged'}}).payload.title).toBe('Merged');
  expect(()=>chooseConflictRevision(local,current,other,{kind:'manual',payload:{}})).toThrow();
  expect(()=>chooseConflictRevision(local,{...current,metadata:{...current.metadata,state:'deleted'}},other,{kind:'current'})).toThrow();
 });
});
