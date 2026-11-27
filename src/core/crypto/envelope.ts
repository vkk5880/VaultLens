import { z } from 'zod';
import type { VaultKeys } from './keys';
import { authenticatedData, envelopeIdentity } from './aad';
import type { EnvelopeIdentity } from './aad';
import { decodeBytes, encodeBytes, webCrypto } from './kdf';

export const MAX_ENVELOPE_BYTES = 512 * 1024;
export const ciphertextEnvelope = z.object({
  identity: envelopeIdentity, iv: z.string().length(16),
  ciphertext: z.string().min(22).max(Math.ceil((MAX_ENVELOPE_BYTES + 16) * 4 / 3)),
}).strict();
export type CiphertextEnvelope = z.infer<typeof ciphertextEnvelope>;
export interface EncryptionContext {
  profileId: string; policyEpoch: number; signal: AbortSignal;
}
function assertKey(key: CryptoKey) {
  if (key.type !== 'secret' || key.extractable || key.algorithm.name !== 'AES-GCM' ||
      (key.algorithm as AesKeyAlgorithm).length !== 256) throw new Error('POLICY_DENIED');
}
export class VaultCipher {
  constructor(private readonly keys: VaultKeys) {}
  async seal(ctx: EncryptionContext, key: CryptoKey, expected: EnvelopeIdentity, bytes: Uint8Array): Promise<CiphertextEnvelope> {
    assertKey(key);
    const identity = envelopeIdentity.parse(expected);
    if (identity.tier !== 'VAULT' || bytes.byteLength > MAX_ENVELOPE_BYTES || ctx.signal.aborted) throw new Error('POLICY_DENIED');
    const data = new Uint8Array(bytes);
    try {
      await this.keys.reserve(ctx.profileId, identity.namespace, identity.keyId, key, ctx.policyEpoch, ctx.signal);
      if (ctx.signal.aborted) throw new Error('STALE_OPERATION');
      const iv = webCrypto().getRandomValues(new Uint8Array(12));
      const result = await webCrypto().subtle.encrypt({ name: 'AES-GCM', iv,
        additionalData: authenticatedData(identity), tagLength: 128 }, key, data);
      if (ctx.signal.aborted) throw new Error('STALE_OPERATION');
      return { identity, iv: encodeBytes(iv), ciphertext: encodeBytes(new Uint8Array(result)) };
    } finally { data.fill(0); }
  }
}
export async function openEnvelope(key: CryptoKey, expected: EnvelopeIdentity, input: unknown, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  try {
    assertKey(key);
    if (signal.aborted) throw new Error('STALE_OPERATION');
    const envelope = ciphertextEnvelope.parse(input);
    const aad = authenticatedData(expected);
    const claimed = authenticatedData(envelope.identity);
    if (aad.length !== claimed.length || !aad.every((b,i) => b === claimed[i])) throw new Error('POLICY_DENIED');
    const result = new Uint8Array(await webCrypto().subtle.decrypt({ name:'AES-GCM', iv:decodeBytes(envelope.iv,12,12),
      additionalData:aad, tagLength:128 }, key, decodeBytes(envelope.ciphertext,16,MAX_ENVELOPE_BYTES+16)));
    if (signal.aborted) { result.fill(0); throw new Error('STALE_OPERATION'); }
    return result;
  } catch { throw new Error('POLICY_DENIED'); }
}
