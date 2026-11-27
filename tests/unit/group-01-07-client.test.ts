import { describe, expect, it, vi } from 'vitest';
import { runWorker } from '../../src/core/contracts/worker-client';
import { createOperation } from '../../src/core/contracts/runtime';
import type { WireMessage } from '../../src/core/contracts/worker-wire';

const snapshot = { operationId: '123e4567-e89b-42d3-a456-426614174001', profileId: '123e4567-e89b-42d3-a456-426614174002', policyEpoch: 1, capabilityVersion: 1, configVersion: 1, purpose: 'probe' as const };
class TestWorker extends EventTarget {
  sent: WireMessage[] = [];
  postMessage(message: WireMessage) { this.sent.push(message); }
  terminate = vi.fn();
}
describe('disposable worker lifecycle', () => {
  it('cancels and terminates without applying a late result', async () => {
    const controller = new AbortController();
    const worker = new TestWorker();
    const result = runWorker(() => worker as unknown as Worker, createOperation(snapshot, 1000, controller.signal), () => snapshot, { x: 1 }, () => true);
    controller.abort();
    expect(await result).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(worker.sent.at(-1)?.type).toBe('CANCEL');
  });
});
