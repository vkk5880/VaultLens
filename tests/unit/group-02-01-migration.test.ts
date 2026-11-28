import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import {expect,it} from 'vitest';
import {v1Stores} from '../../src/core/storage/migrations';
import {KnowledgeDb} from '../../src/core/storage/db';
it('adds derived stores without touching existing ciphertext',async()=>{
 const old=new Dexie('vaultlens-knowledge');
 old.version(1).stores(v1Stores);
 const profileId='d4c4d89d-5664-4b54-9bac-3c2a62bf4280', id='c4c4d89d-5664-4b54-9bac-3c2a62bf4280';
 try{
  await old.open();
  await old.table('vaultEnvelopes').add({profileId,id,revision:1,envelopeVersion:1,ciphertext:new Uint8Array([1,9,4])});
  old.close();
  const db=new KnowledgeDb();
  try{await db.open();const ciphertext=(await db.vaultEnvelopes.get([profileId,id]))?.ciphertext;expect(ciphertext?.constructor?.name).toBe('Uint8Array');expect(Array.from(ciphertext??[])).toEqual([1,9,4]);expect(await db.drafts.count()).toBe(0);}
  finally{db.close();}
 }finally{old.close();await old.delete();}
});
