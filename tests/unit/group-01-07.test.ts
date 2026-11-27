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

it('rejects getters, sparse arrays, hidden fields and unapproved binary transfers', () => {
  const getter = { get value() { throw new Error('must not read'); } };
  const array = [1];
  Object.defineProperty(array, '0', { get() { throw new Error('must not read'); } });
  expect(boundedData(getter)).toBe(false);
  expect(boundedData(array)).toBe(false);
  expect(boundedData(new Array(2))).toBe(false);
  expect(boundedData({ [Symbol('hidden')]: true })).toBe(false);
  expect(boundedData(new Uint8Array(8))).toBe(false);
  expect(boundedData({ value: Infinity })).toBe(false);
});

it('bounds encoded text including non-ASCII and JSON escape expansion', () => {
  const request = { ...ids, type: 'REQUEST', remainingMs: 100 };
  expect(parseWire({ ...request, payload: '界'.repeat(100_000) })).toBeNull();
  expect(parseWire({ ...request, payload: '\u0000'.repeat(50_000) })).toBeNull();
  expect(parseWire({ ...request, payload: '界'.repeat(100) })).not.toBeNull();
  expect(boundedData({ ['界'.repeat(100)]: 1 }, 256)).toBe(false);
});
