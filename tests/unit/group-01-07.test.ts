import { describe, expect, it } from 'vitest';
import { parseWire, boundedData } from '../../src/core/contracts/worker-wire';

const ids = { version: 1, requestId: '123e4567-e89b-42d3-a456-426614174000', operationId: '123e4567-e89b-42d3-a456-426614174001', profileId: '123e4567-e89b-42d3-a456-426614174002', policyEpoch: 1 };
describe('worker protocol', () => {
  it('accepts bounded requests and rejects malformed or oversized messages', () => {
    const request = { ...ids, type: 'REQUEST', remainingMs: 100, payload: { text: 'synthetic' } };
    expect(parseWire(request)?.type).toBe('REQUEST');
    expect(parseWire({ ...request, version: 2 })).toBeNull();
    expect(parseWire({ ...request, remainingMs: -1 })).toBeNull();
    expect(parseWire({ ...request, payload: 'a'.repeat(300_000) })).toBeNull();
    expect(parseWire({ ...request, signal: 'invalid' })).toBeNull();
  });
  it('rejects cyclic and non-JSON data', () => {
    const data: Record<string, unknown> = {};
    data.self = data;
    expect(boundedData(data)).toBe(false);
    expect(boundedData(new Date())).toBe(false);
  });
});
