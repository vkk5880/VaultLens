import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyEnvelope, rewrapKeyEnvelope, unlockKeyEnvelope } from '../../src/core/crypto/key-envelope';
import { deriveKek, freshKdf } from '../../src/core/crypto/kdf';

const namespace = 'a0000000-0000-4000-8000-000000000001';
beforeEach(() => vi.stubGlobal('isSecureContext', true));
afterEach(() => vi.unstubAllGlobals());

describe('Vault key wrapping', () => {
  it('authenticates the canary and imports a non-extractable AES key', async () => {
    const e = await createKeyEnvelope('a long passphrase', namespace);
    const key = await unlockKeyEnvelope('a long passphrase', e, namespace, e.keyId);
    expect(key.extractable).toBe(false);
    expect(key.algorithm.name).toBe('AES-GCM');
    await expect(unlockKeyEnvelope('wrong', e, namespace, e.keyId)).rejects.toThrow('POLICY_DENIED');
    await expect(unlockKeyEnvelope('a long passphrase', e, crypto.randomUUID(), e.keyId)).rejects.toThrow('POLICY_DENIED');
    const changed = { ...e, canary: { ...e.canary, iv: e.wrapped.iv } };
    await expect(unlockKeyEnvelope('a long passphrase', changed, namespace, e.keyId)).rejects.toThrow('POLICY_DENIED');
  }, 15000);
  it('rewraps the same key without changing the existing canary', async () => {
    const old = await createKeyEnvelope('old password', namespace);
    const next = await rewrapKeyEnvelope('old password', 'new password', old);
    expect(next.keyId).toBe(old.keyId);
    expect(next.canary).toEqual(old.canary);
    expect(next.kdf.salt).not.toBe(old.kdf.salt);
    await expect(unlockKeyEnvelope('new password', next, namespace, next.keyId)).resolves.toBeDefined();
    await expect(unlockKeyEnvelope('old password', next, namespace, next.keyId)).rejects.toThrow();
    await expect(unlockKeyEnvelope('old password', old, namespace, old.keyId)).resolves.toBeDefined();
  }, 20000);
  it('rejects insecure contexts, invalid KDF and oversized passwords', async () => {
    const params = freshKdf();
    await expect(deriveKek('pass', { ...params, iterations: 599999 })).rejects.toThrow();
    await expect(deriveKek('pass', { ...params, iterations: 2000001 })).rejects.toThrow();
    await expect(deriveKek('😀'.repeat(300), params)).rejects.toThrow();
    vi.stubGlobal('isSecureContext', false);
    await expect(deriveKek('pass', params)).rejects.toThrow();
  });
});
