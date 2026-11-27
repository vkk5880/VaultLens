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
    const result = runWorker(() => worker as unknown as Worker, createOperation(snapshot, 1000, controller.signal), () => snapshot, { x: 1 }, () => true, () => true);
    controller.abort();
    expect(await result).toMatchObject({ ok: false, error: { code: 'CANCELLED' } });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
    expect(worker.sent.at(-1)?.type).toBe('CANCEL');
  });
});

it('rejects stale and foreign replies and disposes the worker', async () => {
  const worker = new TestWorker();
  let current = snapshot;
  const result = runWorker(() => worker as unknown as Worker, createOperation(snapshot, 1000, new AbortController().signal), () => current, { x: 1 }, () => true, () => true);
  const request = worker.sent[0]!;
  current = { ...snapshot, policyEpoch: 2 };
  worker.dispatchEvent(new MessageEvent('message', { data: {
    version: request.version, requestId: request.requestId, operationId: request.operationId,
    profileId: request.profileId, policyEpoch: request.policyEpoch, type: 'RESULT', payload: 1,
  } }));
  expect(await result).toMatchObject({ ok: false, error: { code: 'STALE_OPERATION' } });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});
it('does not start a worker for invalid request or already aborted operation', async () => {
  const worker = new TestWorker();
  const create = vi.fn(() => worker as unknown as Worker);
  const ctrl = new AbortController();
  const ctx = createOperation(snapshot, 1000, ctrl.signal);
  expect(await runWorker(create, ctx, () => snapshot, 1, () => true, () => false)).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  ctrl.abort();
  expect(await runWorker(create, ctx, () => snapshot, 1, () => true, () => true)).toMatchObject({ error: { code: 'CANCELLED' } });
  expect(create).not.toHaveBeenCalled();
});
it('rejects duplicate in-flight operation IDs and settles after a worker crash', async () => {
  const worker = new TestWorker();
  const context = createOperation(snapshot, 1000, new AbortController().signal);
  const first = runWorker(() => worker as unknown as Worker, context, () => snapshot, 1, () => true, () => true);
  expect(await runWorker(() => worker as unknown as Worker, context, () => snapshot, 1, () => true, () => true)).toMatchObject({ error: { code: 'CONFLICT' } });
  worker.dispatchEvent(new Event('error'));
  expect(await first).toMatchObject({ error: { code: 'INTERNAL' } });
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});
