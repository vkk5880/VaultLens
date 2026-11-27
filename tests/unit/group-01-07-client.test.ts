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

it('rejects foreign replies, clone failures and timed-out requests', async () => {
  const worker = new TestWorker();
  const context = createOperation(snapshot, 1000, new AbortController().signal);
  const result = runWorker(() => worker as unknown as Worker, context, () => snapshot, 1, () => true, () => true);
  const sent = worker.sent[0]!;
  worker.dispatchEvent(new MessageEvent('message', { data: {
    version: sent.version, requestId: sent.requestId, operationId: sent.operationId,
    profileId: '123e4567-e89b-42d3-a456-426614174099', policyEpoch: sent.policyEpoch, type: 'RESULT', payload: 1,
  } }));
  expect(await result).toMatchObject({ error: { code: 'INVALID_INPUT' } });
  const cloneFailure = new TestWorker();
  vi.spyOn(cloneFailure, 'postMessage').mockImplementation(() => { throw new DOMException('Synthetic clone failure', 'DataCloneError'); });
  expect(await runWorker(() => cloneFailure as unknown as Worker, createOperation(snapshot, 1000, new AbortController().signal), () => snapshot, 1, () => true, () => true)).toMatchObject({ error: { code: 'INTERNAL' } });
  const late = new TestWorker();
  const timed = runWorker(() => late as unknown as Worker, createOperation(snapshot, 50, new AbortController().signal), () => snapshot, 1, () => true, () => true);
  expect(await timed).toMatchObject({ error: { code: 'TIMEOUT' } });
  expect(late.terminate).toHaveBeenCalledTimes(1);
});
it('bounds simultaneous operations and releases capacity after cancellation', async () => {
  const controllers = Array.from({ length: 8 }, () => new AbortController());
  const runs = controllers.map((controller, index) => {
    const current = { ...snapshot, operationId: '123e4567-e89b-42d3-a456-' + String(100 + index).padStart(12, '0') };
    const worker = new TestWorker();
    return runWorker(() => worker as unknown as Worker, createOperation(current, 1000, controller.signal), () => current, 1, () => true, () => true);
  });
  const extra = vi.fn(() => new TestWorker() as unknown as Worker);
  try {
    expect(await runWorker(extra, createOperation(snapshot, 1000, new AbortController().signal), () => snapshot, 1, () => true, () => true)).toMatchObject({ error: { code: 'QUOTA' } });
    expect(extra).not.toHaveBeenCalled();
  } finally { controllers.forEach(controller => controller.abort()); await Promise.all(runs); }
});

it('does not clone a request enlarged by validation', async () => {
  const worker = new TestWorker();
  const payload = { text: 'bounded' };
  const result = await runWorker(() => worker as unknown as Worker,
    createOperation(snapshot, 1000, new AbortController().signal), () => snapshot,
    payload, () => true, () => { payload.text = '界'.repeat(100_000); return true; });
  expect(result).toMatchObject({ ok: false, error: { code: 'INVALID_INPUT' } });
  expect(worker.sent).toEqual([]);
});
