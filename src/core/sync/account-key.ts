import {identity} from '../contracts/domain';
import {createKeyEnvelope,keyEnvelope,unlockReadOnlyKey} from '../crypto/key-envelope';
import type {KeyEnvelope} from '../crypto/key-envelope';
import {decodeBytes,encodeBytes,webCrypto} from '../crypto/kdf';

/** Explicit user-held recovery material. Never derive the Normal key from Google identity or the Vault password. */
export async function createNormalRecovery(namespace:string):Promise<{secret:string;envelope:KeyEnvelope}>{
  identity.parse(namespace);
  const bytes=webCrypto().getRandomValues(new Uint8Array(32));
  try{
    const secret=encodeBytes(bytes);
    return {secret,envelope:await createKeyEnvelope(secret,namespace)};
  }finally{bytes.fill(0);}
}
export async function openNormalRecovery(secret:string,namespace:string,keyId:string,input:unknown):Promise<CryptoKey>{
  const bytes=decodeBytes(secret,32,32);
  bytes.fill(0);
  const envelope=keyEnvelope.parse(input);
  return unlockReadOnlyKey(secret,envelope,namespace,keyId);
}
export async function openVaultRecovery(password:string,namespace:string,keyId:string,input:unknown):Promise<CryptoKey>{
  return unlockReadOnlyKey(password,keyEnvelope.parse(input),namespace,keyId);
}
