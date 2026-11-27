import {describe,expect,it} from 'vitest';
import {normalArchive} from '../../src/core/storage/backup-snapshot';

describe('canonical backup admission',()=>{
 it('rejects a cross-profile or duplicate historical revision',()=>{
  const profileId=crypto.randomUUID(),id=crypto.randomUUID(),now=new Date().toISOString();
  const value={metadata:{schemaVersion:1,id,profileId,revision:1,kind:'note',
   policy:{storage:'NORMAL',egress:'CIPHERTEXT_ONLY',sync:'NEVER',version:1},createdAt:now,updatedAt:now,
   state:'active',lineage:[],origin:'captured'},payload:{title:'Synthetic',tags:[],capturedAt:now,mime:null,hash:null,fields:{text:'test'}}};
  expect(normalArchive.safeParse({value,history:[value]}).success).toBe(true);
  expect(normalArchive.safeParse({value,history:[value,value]}).success).toBe(false);
  expect(normalArchive.safeParse({value,history:[{...value,metadata:{...value.metadata,profileId:crypto.randomUUID()}}]}).success).toBe(false);
 });
});
