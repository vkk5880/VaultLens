import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createNormalRecovery,openNormalRecovery,openVaultRecovery} from '../../src/core/sync/account-key';
import {decideProvisioning,verifyRecoveryIdentity} from '../../src/core/sync/key-provisioning';
beforeEach(()=>vi.stubGlobal('isSecureContext',true));afterEach(()=>vi.unstubAllGlobals());
describe('explicit sync recovery',()=>{
  it('uses independent Normal key material and authenticates the recovery wrapper',async()=>{
    const namespace=crypto.randomUUID(),a=await createNormalRecovery(namespace),b=await createNormalRecovery(namespace);
    expect(a.secret).not.toBe(b.secret);expect(a.envelope.keyId).not.toBe(b.envelope.keyId);
    const key=await openNormalRecovery(a.secret,namespace,a.envelope.keyId,a.envelope);
    expect(key.extractable).toBe(false);
    await expect(openNormalRecovery(b.secret,namespace,a.envelope.keyId,a.envelope)).rejects.toThrow();
    await expect(openVaultRecovery('vault password',namespace,a.envelope.keyId,a.envelope)).rejects.toThrow();
  },20000);
  it('preserves the existing key on a concurrent first provision',()=>{
    const namespace=crypto.randomUUID(),candidate={version:1 as const,namespace,tier:'NORMAL' as const,keyId:crypto.randomUUID()};
    const existing={...candidate,keyId:crypto.randomUUID()};
    expect(decideProvisioning(candidate,null).status).toBe('create');
    expect(decideProvisioning(candidate,existing)).toEqual({status:'recovery-required',identity:existing});
    expect(decideProvisioning(candidate,candidate).status).toBe('same-key');
    expect(()=>verifyRecoveryIdentity({},candidate)).toThrow();
  });
});
