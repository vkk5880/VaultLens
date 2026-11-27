import { describe, expect, it, vi } from 'vitest';
import { parseWire, payloadTransfer, defaultWireLimits } from '../../src/core/contracts/worker-wire';
import { serveWorker } from '../../src/core/contracts/worker-codec';
import type { WorkerCodec } from '../../src/core/contracts/worker-codec';

const identity = { version: 1, requestId: '123e4567-e89b-42d3-a456-426614174000',
  operationId: '123e4567-e89b-42d3-a456-426614174001', profileId: '123e4567-e89b-42d3-a456-426614174002', policyEpoch: 1 };
const request = (payload: unknown) => ({ ...identity, type: 'REQUEST', remainingMs: 1000, payload });
const number = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const codec: WorkerCodec<number, number> = { request: number, result: number, limits: defaultWireLimits };
class Endpoint {
  private target = new EventTarget();
  postMessage = vi.fn();
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void) { this.target.addEventListener(type, listener as EventListener); }
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void) { this.target.removeEventListener(type, listener as EventListener); }
  receive(data: unknown) { this.target.dispatchEvent(new MessageEvent('message', { data })); }
}

describe('typed worker transport', () => {
  it('denies binary by default and bounds explicit direct transfers', () => {
    const buffer = new ArrayBuffer(8);
    const limits = { jsonBytes: 1024, binaryBytes: 8 };
    expect(parseWire(request(buffer))).toBeNull();
    expect(parseWire(request(buffer), limits)?.type).toBe('REQUEST');
    expect(payloadTransfer(buffer, limits)).toEqual([buffer]);
    expect(parseWire(request(new ArrayBuffer(9)), limits)).toBeNull();
    expect(payloadTransfer(new ArrayBuffer(9), limits)).toEqual([]);
    expect(parseWire(request({ nested: buffer }), limits)).toBeNull();
    expect(parseWire(request(new Uint8Array(buffer)), limits)).toBeNull();
    expect(parseWire(request(buffer), { ...limits, binaryBytes: Infinity })).toBeNull();
  });
  it('validates both worker boundaries and drops a cancelled result', async () => {
    const endpoint = new Endpoint();
    const execute = vi.fn(async (value: number) => value * 2);
    serveWorker(endpoint, codec, execute);
    endpoint.receive(request('wrong'));
    expect(execute).not.toHaveBeenCalled();
    expect(endpoint.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'ERROR' }), []);
    const next = new Endpoint();
    serveWorker(next, codec, execute);
    next.receive(request(4));
    await vi.waitFor(() => expect(next.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'RESULT', payload: 8 }), []));
    const cancelled = new Endpoint();
    serveWorker(cancelled, codec, execute);
    cancelled.receive(request(5));
    cancelled.receive({ ...identity, type: 'CANCEL' });
    await Promise.resolve();
    expect(cancelled.postMessage).not.toHaveBeenCalled();
  });
});
