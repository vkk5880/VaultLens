import { z } from 'zod';

export const KDF_ITERATIONS = 600_000;
export function webCrypto(): Crypto {
  if (globalThis.isSecureContext !== true || !globalThis.crypto?.subtle) throw new Error('POLICY_DENIED');
  return globalThis.crypto;
}
export function encodeBytes(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function decodeBytes(value: string, min: number, max: number): Uint8Array<ArrayBuffer> {
  if (typeof value !== 'string' || value.length > Math.ceil(max * 4 / 3) ||
      !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) throw new Error('INVALID_INPUT');
  const bytes = Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  if (bytes.length < min || bytes.length > max || encodeBytes(bytes) !== value) throw new Error('INVALID_INPUT');
  return bytes;
}
export const kdfParams = z.object({
  version: z.literal(1), iterations: z.number().int().min(KDF_ITERATIONS).max(2_000_000),
  salt: z.string().min(22).max(86),
}).strict();
export type KdfParams = z.infer<typeof kdfParams>;
export function freshKdf(): KdfParams {
  return { version: 1, iterations: KDF_ITERATIONS, salt: encodeBytes(webCrypto().getRandomValues(new Uint8Array(16))) };
}
export async function deriveKek(password: string, input: KdfParams): Promise<CryptoKey> {
  const params = kdfParams.parse(input);
  if (typeof password !== 'string' || password.length > 1024) throw new Error('INVALID_INPUT');
  const bytes = new TextEncoder().encode(password);
  try {
    if (!bytes.length || bytes.length > 1024) throw new Error('INVALID_INPUT');
    const salt = decodeBytes(params.salt, 16, 64);
    const subtle = webCrypto().subtle;
    const material = await subtle.importKey('raw', bytes, 'PBKDF2', false, ['deriveKey']);
    return await subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: params.iterations },
      material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  } finally { bytes.fill(0); }
}
