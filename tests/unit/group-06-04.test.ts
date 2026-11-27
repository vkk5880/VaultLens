import {describe,expect,it} from 'vitest';
import {vaultRecord,vaultPackage} from '../../src/core/crypto/vault-repository';

const id='a0000000-0000-4000-8000-000000000001',profileId='a0000000-0000-4000-8000-000000000002';
const now='2026-11-27T00:00:00.000Z';
const value={metadata:{schemaVersion:1,id,profileId,revision:1,kind:'secret',policy:{storage:'VAULT',egress:'NEVER',sync:'NEVER',version:1},
  createdAt:now,updatedAt:now,state:'active',origin:'captured',lineage:[]},
  payload:{title:'Private',tags:[],capturedAt:now,mime:null,hash:null,fields:{text:'protected'}}};
describe('protected record validation',()=>{
  it('accepts encrypted-repository input for a secret only in Vault with no egress',()=>{
    expect(vaultPackage.safeParse({value,history:[]}).success).toBe(true);
    expect(vaultRecord.safeParse({...value,metadata:{...value.metadata,policy:{...value.metadata.policy,egress:'APPROVED_CLOUD'}}}).success).toBe(false);
  });
  it('rejects attachment metadata, stale state and unexpected payload fields',()=>{
    expect(vaultRecord.safeParse({...value,payload:{...value.payload,mime:'application/pdf'}}).success).toBe(false);
    expect(vaultRecord.safeParse({...value,metadata:{...value.metadata,state:'superseded'}}).success).toBe(false);
    expect(vaultRecord.safeParse({...value,payload:{...value.payload,unapproved:'data'}}).success).toBe(false);
  });
});

it('accepts authenticated Vault history without permitting cross-kind or cross-profile history',()=>{
 const next={...value,metadata:{...value.metadata,revision:2}};
 expect(vaultPackage.safeParse({value:next,history:[value]}).success).toBe(true);
 expect(vaultPackage.safeParse({value:next,history:[{...value,metadata:{...value.metadata,kind:'note'}}]}).success).toBe(false);
 expect(vaultPackage.safeParse({value:next,history:[{...value,metadata:{...value.metadata,profileId:crypto.randomUUID()}}]}).success).toBe(false);
});
