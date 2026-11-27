import { describe, expect, it, vi } from 'vitest';
import { createOperation, isCurrent, remainingMs, executionOutcome } from '../../src/core/contracts/runtime';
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

it('keeps requested mode separate from observed source and rejects raw errors', () => {
  const outcome = { status: 'success', requestedMode: 'PREFER_ON_DEVICE', observedSource: 'UNKNOWN', configVersion: 1 };
  expect(executionOutcome.safeParse(outcome).success).toBe(true);
  expect(executionOutcome.safeParse({ ...outcome, observedSource: 'PREFER_ON_DEVICE' }).success).toBe(false);
  expect(executionOutcome.safeParse({ ...outcome, status: 'failure', error: { ...failure('INTERNAL'), message: 'private' } }).success).toBe(false);
});
it('uses monotonic time despite wall-clock changes', () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1);
  try {
    const context = createOperation(snapshot, 1000, new AbortController().signal);
    clock.mockReturnValue(Number.MAX_SAFE_INTEGER);
    expect(isCurrent(context, snapshot)).toBe(true);
    expect(isCurrent(context, { ...snapshot, configVersion: 2 })).toBe(false);
  } finally { clock.mockRestore(); }
});
