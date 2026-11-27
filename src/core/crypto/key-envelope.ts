import { z } from 'zod';
import { identity } from '../contracts/domain';
import { decodeBytes, deriveKek, encodeBytes, freshKdf, kdfParams, webCrypto } from './kdf';

const box = z.object({ iv: z.string().length(16), ciphertext: z.string().max(128) }).strict();
export const keyEnvelope = z.object({
  version: z.literal(1), namespace: identity, keyId: identity, kdf: kdfParams,
  wrapped: box, canary: box,
}).strict();
export type KeyEnvelope = z.infer<typeof keyEnvelope>;
const encoder = new TextEncoder();
const canaryBytes = encoder.encode('VaultLens:key-canary:v1');
const aad = (value: unknown[]) => encoder.encode(JSON.stringify(value));
const wrapAad = (e: Pick<KeyEnvelope, 'version' | 'namespace' | 'keyId' | 'kdf'>) =>
  aad([e.version, 'wrap', e.namespace, e.keyId, e.kdf.version, e.kdf.iterations, e.kdf.salt]);
const checkAad = (e: Pick<KeyEnvelope, 'version' | 'namespace' | 'keyId'>) =>
  aad([e.version, 'canary', e.namespace, e.keyId]);

async function seal(key: CryptoKey, bytes: Uint8Array<ArrayBuffer>, additionalData: Uint8Array<ArrayBuffer>) {
  const iv = webCrypto().getRandomValues(new Uint8Array(12));
  const encrypted = await webCrypto().subtle.encrypt({ name: 'AES-GCM', iv, additionalData, tagLength: 128 }, key, bytes);
  return { iv: encodeBytes(iv), ciphertext: encodeBytes(new Uint8Array(encrypted)) };
}
async function open(key: CryptoKey, value: z.infer<typeof box>, additionalData: Uint8Array<ArrayBuffer>, size: number) {
  return new Uint8Array(await webCrypto().subtle.decrypt({ name: 'AES-GCM', iv: decodeBytes(value.iv, 12, 12),
    additionalData, tagLength: 128 }, key, decodeBytes(value.ciphertext, size + 16, size + 16)));
}
const importDek = (raw: Uint8Array<ArrayBuffer>) =>
  webCrypto().subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function authenticatedMaterial(password: string, input: unknown, namespace: string, keyId: string) {
  const e = keyEnvelope.parse(input);
  if (e.namespace !== namespace || e.keyId !== keyId) throw new Error('POLICY_DENIED');
  // Bound and validate all encoded values before spending KDF work.
  decodeBytes(e.wrapped.iv, 12, 12); decodeBytes(e.wrapped.ciphertext, 48, 48);
  decodeBytes(e.canary.iv, 12, 12); decodeBytes(e.canary.ciphertext, canaryBytes.length + 16, canaryBytes.length + 16);
  const raw = await open(await deriveKek(password, e.kdf), e.wrapped, wrapAad(e), 32);
  try {
    const key = await importDek(raw);
    const check = await open(key, e.canary, checkAad(e), canaryBytes.length);
    try {
      if (!check.every((b, i) => b === canaryBytes[i])) throw new Error('POLICY_DENIED');
    } finally { check.fill(0); }
    return { raw, key };
  } catch { raw.fill(0); throw new Error('POLICY_DENIED'); }
}
export async function createKeyEnvelope(password: string, namespace: string): Promise<KeyEnvelope> {
  identity.parse(namespace);
  const header = { version: 1 as const, namespace, keyId: webCrypto().randomUUID(), kdf: freshKdf() };
  const raw = webCrypto().getRandomValues(new Uint8Array(32));
  try {
    const wrapped = await seal(await deriveKek(password, header.kdf), raw, wrapAad(header));
    const canary = await seal(await importDek(raw), canaryBytes, checkAad(header));
    return { ...header, wrapped, canary };
  } finally { raw.fill(0); }
}
export async function unlockKeyEnvelope(password: string, input: unknown, namespace: string, keyId: string): Promise<CryptoKey> {
  try {
    const { raw, key } = await authenticatedMaterial(password, input, namespace, keyId);
    raw.fill(0);
    return key;
  } catch { throw new Error('POLICY_DENIED'); }
}
/** Imported recovery keys are decrypt-only and can never reserve a new local writer budget. */
export async function unlockReadOnlyKey(password:string,input:unknown,namespace:string,keyId:string):Promise<CryptoKey>{
  try{
    const {raw}=await authenticatedMaterial(password,input,namespace,keyId);
    try{return await webCrypto().subtle.importKey('raw',raw,'AES-GCM',false,['decrypt']);}
    finally{raw.fill(0);}
  }catch{throw new Error('POLICY_DENIED');}
}
export async function rewrapKeyEnvelope(oldPassword: string, newPassword: string, input: KeyEnvelope): Promise<KeyEnvelope> {
  const e = keyEnvelope.parse(input);
  const { raw } = await authenticatedMaterial(oldPassword, e, e.namespace, e.keyId);
  try {
    const header = { ...e, kdf: freshKdf() };
    const candidate = { ...header, wrapped: await seal(await deriveKek(newPassword, header.kdf), raw, wrapAad(header)) };
    await unlockKeyEnvelope(newPassword, candidate, e.namespace, e.keyId);
    return candidate;
  } finally { raw.fill(0); }
}
