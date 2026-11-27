import {describe,it,expect} from 'vitest';
import {record} from '../../src/core/contracts/domain';
import {allowsNormalPolicyChange,privateOnContentChange} from '../../src/core/policy/policy-change';
import {permits,operations} from '../../src/core/policy/classification';
import type {PolicyScope} from '../../src/core/policy/classification';

const id='123e4567-e89b-42d3-a456-426614174000',profileId='123e4567-e89b-42d3-a456-426614174001';
const before=record.parse({schemaVersion:1,id,profileId,revision:1,kind:'note',
 policy:{storage:'NORMAL',egress:'NEVER',sync:'NEVER',version:1},createdAt:'2026-01-01T00:00:00Z',
 updatedAt:'2026-01-01T00:00:00Z',state:'active',origin:'captured',lineage:[]});
const review={confirmed:true,independentPublic:true,ciphertextOptIn:true};
describe('03.01 reviewed policy changes',()=>{
 it('requires independently reviewed public promotion, exact revision and independent sync opt-in',()=>{
  const after=record.parse({...before,revision:2,policy:{...before.policy,version:2,egress:'APPROVED_CLOUD',sync:'CIPHERTEXT_OPT_IN'}});
  expect(allowsNormalPolicyChange(before,after,review)).toBe(true);
  expect(allowsNormalPolicyChange(before,after,{...review,confirmed:false})).toBe(false);
  expect(allowsNormalPolicyChange(before,after,{...review,independentPublic:false})).toBe(false);
  expect(allowsNormalPolicyChange(before,after,{...review,ciphertextOptIn:false})).toBe(false);
  expect(allowsNormalPolicyChange(before,{...after,revision:3},review)).toBe(false);
 });
 it('fails closed for every transfer in strict mode or NEVER tier',()=>{
  const scope:PolicyScope={strict:'STRICT_PENDING',vaultUnlocked:true,chatLocalOnly:false,humanConfirmed:true,
   publicReviewed:true,capabilityVerified:true,ciphertextVerified:true,ciphertextOptIn:true};
  const local=new Set(['view','reveal','local-read','model-read','index','mutate']);
  for(const storage of ['NORMAL','VAULT'] as const)for(const egress of ['NEVER','CIPHERTEXT_ONLY','APPROVED_CLOUD'] as const){
   for(const op of operations){
    if(local.has(op))continue;
    expect(permits({storage,egress,sync:'NEVER',version:1},false,op,scope)).toBe(false);
    if(egress==='NEVER')expect(permits({storage,egress,sync:'NEVER',version:1},false,op,{...scope,strict:'ONLINE_ALLOWED'})).toBe(false);
   }
  }
 });
});

it('new bytes revoke an older approved record permission',()=>{
 expect(privateOnContentChange({storage:'NORMAL',egress:'APPROVED_CLOUD',sync:'CIPHERTEXT_OPT_IN',version:2}))
  .toEqual({storage:'NORMAL',egress:'NEVER',sync:'NEVER',version:3});
 expect(privateOnContentChange(before.policy)).toEqual(before.policy);
});
