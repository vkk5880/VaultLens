import {z} from 'zod';
import {identity} from '../contracts/domain';
import type {KeyEnvelope} from '../crypto/key-envelope';
import {keyEnvelope} from '../crypto/key-envelope';

export const syncKeyIdentity=z.object({version:z.literal(1),namespace:identity,keyId:identity,
  tier:z.enum(['NORMAL','VAULT'])}).strict();
export type SyncKeyIdentity=z.infer<typeof syncKeyIdentity>;
export type ProvisioningOutcome=
  {status:'create';identity:SyncKeyIdentity}|{status:'same-key';identity:SyncKeyIdentity}|{status:'recovery-required';identity:SyncKeyIdentity};
/** Pure transaction decision; callers must establish the remote identity once using CAS.
 * Recovery envelopes remain local; an imported key is read-only until writer-budget approval.
 */
export function decideProvisioning(candidate:SyncKeyIdentity,remote:unknown|null):ProvisioningOutcome{
  const proposed=syncKeyIdentity.parse(candidate);
  if(remote===null)return {status:'create',identity:proposed};
  const current=syncKeyIdentity.parse(remote);
  if(current.namespace!==proposed.namespace||current.tier!==proposed.tier)
    throw new Error('POLICY_DENIED');
  return current.keyId===proposed.keyId?{status:'same-key',identity:current}:{status:'recovery-required',identity:current};
}
export function verifyRecoveryIdentity(input:unknown,expected:SyncKeyIdentity):KeyEnvelope{
  const target=syncKeyIdentity.parse(expected),envelope=keyEnvelope.parse(input);
  if(envelope.namespace!==target.namespace||envelope.keyId!==target.keyId)throw new Error('POLICY_DENIED');
  return envelope;
}
