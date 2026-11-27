import { vi } from 'vitest';
import { createOperation } from '../../../src/core/contracts/runtime';
import { profile } from './migration-fixtures';

export function operation(epoch: number) {
  return createOperation({ operationId: crypto.randomUUID(), profileId: profile, policyEpoch: epoch,
    configVersion: 1, capabilityVersion: 1, purpose: 'mutate' }, 30000, new AbortController().signal);
}

/** Deterministic test-only lock double; not physical tab/lock proof. */
export function installSerialLocks() {
  const tails = new Map<string, Promise<unknown>>();
  vi.stubGlobal('navigator', Object.create(globalThis.navigator ?? null, {
    locks: { value: { request(name: string, _options: unknown, work: () => Promise<unknown>) {
      const task = (tails.get(name) ?? Promise.resolve()).catch(() => {}).then(work);
      tails.set(name, task);
      return task;
    } } },
  }));
}
