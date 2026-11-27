import { identity, revision } from '../contracts/domain';
import type { KnowledgeDb } from '../storage/db';
import { readEpoch, bumpEpoch } from '../storage/transactions';
import { withWriter, notifyPolicyEpoch } from '../storage/writer-lock';
import { createKeyEnvelope, keyEnvelope, rewrapKeyEnvelope, unlockKeyEnvelope } from './key-envelope';
import type { KeyEnvelope } from './key-envelope';

export interface KeyEnvelopeRow {
  profileId: string; id: string; revision: number; keyId: string; value: unknown;
}
export const keyBudgetId = (keyId: string) => 'crypto:invocations:' + identity.parse(keyId);
export const MAX_KEY_INVOCATIONS = 2 ** 24;

export class VaultKeys {
  #newEnvelopes=new WeakSet<KeyEnvelope>();
  #authenticated = new WeakMap<CryptoKey, { profileId:string; namespace:string; keyId:string }>();
  constructor(private readonly db: KnowledgeDb) {}
  async setup(profileId: string, namespace: string, password: string, epoch: number, signal: AbortSignal): Promise<void> {
    identity.parse(profileId); identity.parse(namespace);
    const candidate=await this.prepareNew(namespace,password);
    await this.commitNew(profileId,candidate,epoch,signal);
  }
  /** Only fresh locally generated keys can obtain a new writer invocation ledger. */
  async prepareNew(namespace:string,password:string):Promise<KeyEnvelope>{
    const candidate=await createKeyEnvelope(password,identity.parse(namespace));
    await unlockKeyEnvelope(password,candidate,namespace,candidate.keyId);
    Object.freeze(candidate.kdf);Object.freeze(candidate.wrapped);Object.freeze(candidate.canary);Object.freeze(candidate);
    this.#newEnvelopes.add(candidate);return candidate;
  }
  async commitNew(profileId:string,candidate:KeyEnvelope,epoch:number,signal:AbortSignal,
      bind?:()=>Promise<void>){
    identity.parse(profileId);
    if(!this.#newEnvelopes.has(candidate))throw new Error('POLICY_DENIED');
    const namespace=candidate.namespace;
    // Consume the capability even on a failed transaction. An imported recovery envelope can never use it.
    this.#newEnvelopes.delete(candidate);
    await withWriter(profileId, signal, () => this.db.transaction('rw', [this.db.keyEnvelopes, this.db.settings], async () => {
      if (signal.aborted || await readEpoch(this.db) !== epoch) throw new Error('STALE_OPERATION');
      if (await this.db.keyEnvelopes.get([profileId, namespace]) || await this.db.settings.get(keyBudgetId(candidate.keyId))) throw new Error('CONFLICT');
      await bind?.();
      if(signal.aborted||await readEpoch(this.db)!==epoch)throw new Error('STALE_OPERATION');
      await this.db.keyEnvelopes.add({ profileId, id: namespace, revision: 1, keyId: candidate.keyId, value: candidate });
      // The initial canary consumed one DEK invocation. The new key is not exposed before this transaction.
      await this.db.settings.add({ key: keyBudgetId(candidate.keyId), value: 1 });
    }));
  }
  async read(profileId: string, namespace: string): Promise<{ row: KeyEnvelopeRow; envelope: KeyEnvelope }> {
    identity.parse(profileId); identity.parse(namespace);
    const row = await this.db.keyEnvelopes.get([profileId, namespace]);
    if (!row) throw new Error('POLICY_DENIED');
    revision.parse(row.revision);
    const envelope = keyEnvelope.parse(row.value);
    if (envelope.namespace !== namespace || envelope.keyId !== row.keyId) throw new Error('POLICY_DENIED');
    return { row, envelope };
  }
  async authenticate(profileId:string, namespace:string, password:string) {
    const {row,envelope}=await this.read(profileId,namespace);
    const key=await unlockKeyEnvelope(password,envelope,namespace,row.keyId);
    this.#authenticated.set(key,{profileId,namespace,keyId:row.keyId});
    return {row,key};
  }
  async changePassword(profileId: string, namespace: string, oldPassword: string, newPassword: string,
      epoch: number, signal: AbortSignal): Promise<void> {
    const { row, envelope } = await this.read(profileId, namespace);
    const value = await rewrapKeyEnvelope(oldPassword, newPassword, envelope);
    await withWriter(profileId, signal, () => this.db.transaction('rw', [this.db.keyEnvelopes, this.db.settings], async () => {
      const current = await this.db.keyEnvelopes.get([profileId, namespace]);
      if (signal.aborted || await readEpoch(this.db) !== epoch || current?.revision !== row.revision || current.keyId !== row.keyId)
        throw new Error('STALE_OPERATION');
      await this.db.keyEnvelopes.put({ ...row, revision: revision.parse(row.revision + 1), value });
      await bumpEpoch(this.db,epoch);
    }));
    notifyPolicyEpoch();
  }
  async reserve(profileId: string, namespace: string, keyId: string, keyObject:CryptoKey, epoch: number, signal: AbortSignal, count = 1): Promise<void> {
    const bound=this.#authenticated.get(keyObject);
    if(!bound||bound.profileId!==profileId||bound.namespace!==namespace||bound.keyId!==keyId)throw new Error('POLICY_DENIED');
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_KEY_INVOCATIONS) throw new Error('INVALID_INPUT');
    await withWriter(profileId, signal, () => this.db.transaction('rw', [this.db.settings, this.db.keyEnvelopes], async () => {
      if (signal.aborted || await readEpoch(this.db) !== epoch ||
          (await this.db.keyEnvelopes.get([profileId, namespace]))?.keyId !== keyId) throw new Error('STALE_OPERATION');
      const key = keyBudgetId(keyId), used = (await this.db.settings.get(key))?.value;
      if (typeof used !== 'number' || !Number.isSafeInteger(used) || used < 1 || used > MAX_KEY_INVOCATIONS - count)
        throw new Error('QUOTA');
      await this.db.settings.put({ key, value: used + count });
    }));
  }
}
