import {describe,expect,it,vi} from 'vitest';
import {VaultSession} from '../../src/core/crypto/vault-session';
import type {KnowledgeDb} from '../../src/core/storage/db';

describe('Vault session denial',()=>{
  it('starts locked, never exposes access without unlock, and rejects disposed sessions',async()=>{
    const session=new VaultSession({} as KnowledgeDb,crypto.randomUUID(),crypto.randomUUID(),vi.fn());
    expect(session.unlocked).toBe(false);
    await expect(session.access()).rejects.toThrow('POLICY_DENIED');
    session.beginLock();
    await expect(session.unlock('passphrase')).rejects.toThrow('POLICY_DENIED');
    session.endLock();session.dispose();
    await expect(session.unlock('passphrase')).rejects.toThrow('POLICY_DENIED');
  });
});
