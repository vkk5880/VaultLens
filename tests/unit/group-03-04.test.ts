import {describe,it,expect} from 'vitest';
import {allowsTransfer} from '../../src/core/policy/transfer';
import type {PolicyScope} from '../../src/core/policy/classification';
const scope:PolicyScope={strict:'ONLINE_ALLOWED',vaultUnlocked:true,chatLocalOnly:false,humanConfirmed:true,
 publicReviewed:true,capabilityVerified:true,ciphertextVerified:true,ciphertextOptIn:true};
const policy={storage:'NORMAL',egress:'CIPHERTEXT_ONLY',sync:'CIPHERTEXT_OPT_IN',version:1};
describe('03.04 transfers',()=>{
 it('denies raw and strict ciphertext exports',()=>{
  expect(allowsTransfer({operation:'file-export',policy,secret:false,scope,encrypted:false})).toBe(false);
  expect(allowsTransfer({operation:'file-export',policy,secret:false,scope,encrypted:true})).toBe(true);
  expect(allowsTransfer({operation:'file-export',policy,secret:false,scope:{...scope,strict:'STRICT_PENDING'},encrypted:true})).toBe(false);
 });
 it('rejects unsafe external navigation and NEVER transfers',()=>{
  const publicPolicy={...policy,egress:'APPROVED_CLOUD'};
  expect(allowsTransfer({operation:'external-navigation',policy:publicPolicy,secret:false,scope,encrypted:false,destination:'javascript:alert(1)'})).toBe(false);
  expect(allowsTransfer({operation:'clipboard',policy:{...policy,egress:'NEVER',sync:'NEVER'},secret:false,scope,encrypted:false})).toBe(false);
 });
});
