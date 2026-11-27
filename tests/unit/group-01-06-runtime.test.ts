import { describe, expect, it } from 'vitest';
import { createOperation, isCurrent, remainingMs } from '../../src/core/contracts/runtime';
import { failure, safeError } from '../../src/core/contracts/errors';

const snapshot = {
  operationId: '123e4567-e89b-42d3-a456-426614174000',
  profileId: '123e4567-e89b-42d3-a456-426614174001',
  policyEpoch: 1, configVersion: 1, capabilityVersion: 1, purpose: 'infer' as const,
};
describe('runtime contracts', () => {
  it('fences stale operations and cancellation', () => {
    const controller = new AbortController();
    const context = createOperation(snapshot, 1000, controller.signal);
    expect(isCurrent(context, snapshot)).toBe(true);
    expect(isCurrent(context, { ...snapshot, policyEpoch: 2 })).toBe(false);
    expect(remainingMs(context)).toBeLessThanOrEqual(1000);
    controller.abort();
    expect(isCurrent(context, snapshot)).toBe(false);
  });
  it('uses finite bounded deadlines and redacted errors', () => {
    expect(() => createOperation(snapshot, Infinity, new AbortController().signal)).toThrow();
    expect(failure('POLICY_DENIED')).toEqual({ code: 'POLICY_DENIED', retryable: false });
    expect(safeError.safeParse({ ...failure('INTERNAL'), message: 'private' }).success).toBe(false);
  });
});
