import { captureValue } from '../../src/core/knowledge/capture';
import { finishTransition } from '../../src/core/knowledge/policy-transition';
import { VaultSession } from '../../src/core/crypto/vault-session';
import { VaultRepository } from '../../src/core/crypto/vault-repository';
import { VaultTransition } from '../../src/core/crypto/vault-transition';
import { VaultLockCoordinator } from '../../src/core/crypto/lock-coordinator';
import { check, openRecoveryHost, operation, localRepository, profile, namespace, current, password, canary } from './recovery-host';

type Fence = { id: string; operationId: string; revision: number };
let active: { close(): void; read(id: string): Promise<boolean>; lock(): Promise<void> } | undefined;

export async function stageInterrupted(): Promise<Fence> {
  const db = await openRecoveryHost();
  const session = new VaultSession(db, profile, namespace, () => {});
  try {
    check(await db.normalRecords.count() === 0 && await db.vaultEnvelopes.count() === 0 &&
      await db.keyEnvelopes.count() === 0, 'Fresh disposable browser profile required');
    const repo = localRepository(db);
    const record = captureValue(profile, { kind: 'note', title: canary, tags: [], fields: { text: canary } });
    const saved = await repo.save(await operation(db, 'capture'), record, null);
    await session.unlock(password, true);
    const transition = new VaultTransition(db, session, current);
    const fenced = await transition.fence(await operation(db), saved.id, saved.revision, true);
    check(await repo.read(await operation(db, 'retrieve'), saved.id) === null, 'Normal fence failed');
    await session.unlock(password);
    const fail = (changes: Partial<{ state: string }>) => {
      if (changes.state === 'COMMITTED') throw new Error('synthetic commit fault');
    };
    db.mutationJournal.hook('updating', fail);
    let failed = false;
    try { await transition.resume(await operation(db), fenced.operationId); }
    catch { failed = true; }
    finally { db.mutationJournal.hook('updating').unsubscribe(fail); }
    check(failed && (await db.mutationJournal.get([profile, fenced.operationId]))?.state === 'STAGED', 'Stage fault failed');
    const row = await db.vaultEnvelopes.get([profile, saved.id]);
    check(row?.revision === fenced.revision && !new TextDecoder().decode(row.ciphertext).includes(canary), 'Invalid staged envelope');
    return { id: saved.id, operationId: fenced.operationId, revision: fenced.revision };
  } finally { session.dispose(); db.close(); }
}

export async function finishAfterRestart(fence: Fence) {
  const db = await openRecoveryHost();
  const session = new VaultSession(db, profile, namespace, () => {});
  try {
    await session.unlock(password);
    const transition = new VaultTransition(db, session, current);
    const committed = await transition.resume(await operation(db), fence.operationId);
    check(committed.revision === fence.revision, 'Unexpected revision');
    const vault = new VaultRepository(db, session, current);
    let denied = false;
    try { await vault.read(await operation(db, 'retrieve'), fence.id, 'manual'); } catch { denied = true; }
    check(denied, 'Unclean envelope visible');
    const result = await finishTransition(db, await operation(db), committed, {
      current, purgeAndVerify: async () => await db.indexState.where('profileId').equals(profile).count() === 0,
    });
    check(result === 'cleaned' && await db.normalRecords.count() === 0 && await db.revisions.count() === 0 &&
      await db.vaultEnvelopes.count() === 1, 'Protected cleanup failed');
    const value = await vault.read(await operation(db, 'retrieve'), fence.id, 'manual');
    return { revision: value.metadata.revision, matches: value.payload.title === canary,
      journal: (await db.mutationJournal.get([profile, fence.operationId]))?.state };
  } finally { session.dispose(); db.close(); }
}

export async function openLockSession() {
  if (active) throw new Error('Recovery session already open');
  const db = await openRecoveryHost();
  const session = new VaultSession(db, profile, namespace, () => {});
  try {
    await session.unlock(password);
    const coordinator = new VaultLockCoordinator(db, session, { clear() {} });
    const vault = new VaultRepository(db, session, current);
    active = {
      close() { coordinator.close(); db.close(); },
      async read(id) {
        try { return (await vault.read(await operation(db, 'retrieve'), id, 'manual')).payload.title === canary; }
        catch { return false; }
      },
      lock: () => coordinator.lock(),
    };
  } catch (error) { session.dispose(); db.close(); throw error; }
}
export async function readUnlocked(id: string) { return active?.read(id) ?? false; }
export async function lockSession() { if (!active) throw new Error('Missing session'); await active.lock(); }
export function closeSession() { active?.close(); active = undefined; }
