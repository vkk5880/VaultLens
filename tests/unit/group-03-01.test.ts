import { describe,it,expect } from 'vitest';
import { defaultPolicy, permits } from '../../src/core/policy/classification';
import type { PolicyScope } from '../../src/core/policy/classification';
import { sameFence } from '../../src/core/policy/epoch';

const online:PolicyScope={strict:'ONLINE_ALLOWED',vaultUnlocked:true,chatLocalOnly:false,humanConfirmed:true,
 publicReviewed:true,capabilityVerified:true,ciphertextVerified:true,ciphertextOptIn:true};
describe('03.01 policy',()=>{
 it('defaults to no external transfer',()=>{
  expect(defaultPolicy).toEqual({storage:'NORMAL',egress:'NEVER',sync:'NEVER',version:1});
  for(const operation of ['cloud-ai','live','ciphertext-sync','ciphertext-backup','file-export','clipboard','share','external-navigation'] as const)
   expect(permits(defaultPolicy,false,operation,online)).toBe(false);
  expect(permits(defaultPolicy,false,'local-read',online)).toBe(true);
 });
 it('rejects invalid combinations and strict transfers',()=>{
  const p={...defaultPolicy,egress:'APPROVED_CLOUD'};
  expect(permits({...p,storage:'VAULT'},false,'view',online)).toBe(false);
  expect(permits({...defaultPolicy,sync:'CIPHERTEXT_OPT_IN'},false,'view',online)).toBe(false);
  expect(permits(p,false,'cloud-ai',online)).toBe(true);
  expect(permits(p,false,'cloud-ai',{...online,chatLocalOnly:true})).toBe(false);
  expect(permits(p,false,'cloud-ai',{...online,strict:'STRICT_PENDING'})).toBe(false);
 });
 it('never grants model or index access to secrets',()=>{
  const p={...defaultPolicy,storage:'VAULT'};
  expect(permits(p,true,'reveal',online)).toBe(true);
  for(const op of ['model-read','index','local-read','cloud-ai','clipboard'] as const)
   expect(permits(p,true,op,online)).toBe(false);
  expect(permits(p,true,'reveal',{...online,vaultUnlocked:false})).toBe(false);
 });
 it('invalidates generation changes',()=>{
  const a={profileId:'ad13bf3a-4ba4-4d34-8f41-59e171551df4',policyEpoch:1,accountGeneration:0,unlockGeneration:0,runtimeGeneration:0};
  expect(sameFence(a,a)).toBe(true);
  expect(sameFence(a,{...a,policyEpoch:2})).toBe(false);
  expect(sameFence(a,{...a,unlockGeneration:1})).toBe(false);
 });
});

it('allows only separately opted-in encrypted secret backup, never sync or model access',()=>{
 const p={storage:'VAULT',egress:'CIPHERTEXT_ONLY',sync:'NEVER',version:2};
 expect(permits(p,true,'ciphertext-backup',{...online,vaultUnlocked:false})).toBe(true);
 expect(permits(p,true,'ciphertext-backup',{...online,ciphertextOptIn:false})).toBe(false);
 expect(permits(p,true,'ciphertext-sync',online)).toBe(false);
 expect(permits(p,true,'model-read',online)).toBe(false);
});
