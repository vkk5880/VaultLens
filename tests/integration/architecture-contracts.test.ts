import { expect, it } from 'vitest';
import { appendChatPreview, CHAT_RESPONSE_BYTES, createOperation, isCurrent, observedSource, requestedMode } from '../../src/core/contracts/runtime';
import { canUse, features } from '../../src/core/contracts/capabilities';
import { policy } from '../../src/core/contracts/domain';
import { intersectPolicies } from '../../src/core/contracts/lineage';

const SAMPLE_ID = '00000000-0000-4000-8000-000000000001';
const PROFILE_ID = '00000000-0000-4000-8000-000000000002';

it('enforces bounded runtime operation context and streaming budgets', () => {
  const controller = new AbortController();
  const snapshot = {
    operationId: SAMPLE_ID,
    profileId: PROFILE_ID,
    policyEpoch: 0,
    configVersion: 1,
    capabilityVersion: 1,
    purpose: 'infer' as const,
  };
  const ctx = createOperation(snapshot, 5_000, controller.signal);
  expect(isCurrent(ctx, snapshot)).toBe(true);
  expect(isCurrent(ctx, { ...snapshot, policyEpoch: 1 })).toBe(false);
  controller.abort();
  expect(isCurrent(ctx, snapshot)).toBe(false);

  const full = 'x'.repeat(CHAT_RESPONSE_BYTES);
  expect(appendChatPreview('', full)).toHaveLength(CHAT_RESPONSE_BYTES);
  expect(appendChatPreview(full, 'y')).toHaveLength(CHAT_RESPONSE_BYTES);
});

it('preserves canonical contract invariants and denies unknown or strict-mode online capabilities', () => {
  expect(requestedMode.options).toEqual([
    'ONLY_ON_DEVICE',
    'ONLY_IN_CLOUD',
    'PREFER_ON_DEVICE',
    'PREFER_IN_CLOUD',
  ]);
  expect(observedSource.options).toEqual(['ON_DEVICE', 'IN_CLOUD', 'UNKNOWN']);
  expect(features).toHaveLength(13);

  for (const feature of features) {
    expect(canUse(feature, undefined, true)).toBe(false);
  }
  expect(
    canUse(
      'cloudText',
      {
        compiled: true,
        execution: 'online',
        probe: 'ready',
        connected: true,
        policyAllowed: true,
        consentAllowed: true,
        releaseEnabled: true,
        remoteAllowed: true,
        evidenceId: 'verified-cloud',
      },
      true,
    ),
  ).toBe(false);

  expect(policy.safeParse({ storage: 'VAULT', egress: 'APPROVED_CLOUD', sync: 'NEVER', version: 1 }).success).toBe(false);
  expect(policy.safeParse({ storage: 'NORMAL', egress: 'NEVER', sync: 'CIPHERTEXT_OPT_IN', version: 1 }).success).toBe(false);

  const intersected = intersectPolicies(
    [
      { storage: 'NORMAL', egress: 'APPROVED_CLOUD', sync: 'CIPHERTEXT_OPT_IN', version: 1 },
      { storage: 'VAULT', egress: 'NEVER', sync: 'NEVER', version: 1 },
    ],
    2,
  );
  expect(intersected).toEqual({ storage: 'VAULT', egress: 'NEVER', sync: 'NEVER', version: 2 });
});
