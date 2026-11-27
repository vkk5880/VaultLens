/// <reference types="vite/client" />
import { createOperation } from '../../src/core/contracts/runtime';
import type { OperationContext } from '../../src/core/contracts/runtime';
import { KnowledgeRepository } from '../../src/core/knowledge/repository';
import { openKnowledgeDb } from '../../src/core/storage/db';
import type { KnowledgeDb } from '../../src/core/storage/db';
import { readEpoch } from '../../src/core/storage/transactions';
import { isProbeOrigin } from './origin';

export const profile = 'e0000000-0000-4000-8000-000000000001';
export const namespace = 'e0000000-0000-4000-8000-000000000002';
export const canary = 'VL9_SYNTHETIC_PHYSICAL_RECOVERY';
export const password = 'synthetic physical recovery passphrase';
export async function openRecoveryHost() {
  if (location.origin !== 'http://127.0.0.1:4174' ||
      !isProbeOrigin(import.meta.env, location.origin) || !navigator.locks) {
    throw new Error('Disposable physical recovery harness only');
  }
  const db = await openKnowledgeDb(() => { throw new Error('Unexpected blocked database'); });
  return db;
}
export async function operation(db: KnowledgeDb, purpose: OperationContext['purpose'] = 'mutate') {
  return createOperation({ operationId: crypto.randomUUID(), profileId: profile,
    policyEpoch: await readEpoch(db), configVersion: 1, capabilityVersion: 1, purpose },
  60000, new AbortController().signal);
}
export const current = (ctx: OperationContext) => ctx.profileId === profile &&
  !ctx.signal.aborted && performance.now() < ctx.deadline;
export function localRepository(db: KnowledgeDb) {
  // Isolated synthetic fixture authority. Real browser locks, crypto and storage are not doubled.
  return new KnowledgeRepository(db, { current, allows: (ctx, metadata, action, effective) =>
    current(ctx) && metadata.profileId === profile && metadata.kind !== 'secret' &&
    effective.storage === 'NORMAL' && effective.egress === 'NEVER' &&
    (action === 'read' || ctx.purpose === 'mutate' || ctx.purpose === 'capture') });
}
export function check(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(reason);
}
