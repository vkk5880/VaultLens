import { describe, expect, it } from 'vitest';
import { intersectPolicies, resolveLineage } from '../../src/core/contracts/lineage';

const profileId = '123e4567-e89b-42d3-a456-426614174001';
const id = (n: number) => '123e4567-e89b-42d3-a456-' + String(n).padStart(12, '0');
const open = { storage: 'NORMAL', egress: 'APPROVED_CLOUD', sync: 'CIPHERTEXT_OPT_IN', version: 1 } as const;
const closed = { storage: 'VAULT', egress: 'NEVER', sync: 'NEVER', version: 2 } as const;
const capture = (n: number, policy = open as typeof open | typeof closed) => ({
  id: id(n), profileId, schemaVersion: 1, revision: 1, kind: 'note', state: 'active',
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  policy, origin: 'captured', lineage: [] as unknown[],
});
const source = (item: ReturnType<typeof capture>) => ({
  id: item.id, profileId: item.profileId, revision: item.revision, policyVersion: item.policy.version,
});
const derived = (n: number, ...parents: ReturnType<typeof capture>[]) => ({
  ...capture(n), origin: 'derived', lineage: parents.map(source),
});

describe('lineage permission intersection', () => {
  it('inherits most restrictive storage and both transfer permissions', () => {
    expect(intersectPolicies([open, closed], 3)).toEqual({ ...closed, version: 3 });
    expect(intersectPolicies([open, { ...open, sync: 'NEVER' }], 3)).toEqual({ ...open, sync: 'NEVER', version: 3 });
    expect(intersectPolicies([open, { ...open, egress: 'unknown' }], 3)).toBeNull();
    expect(intersectPolicies([], 3)).toBeNull();
  });
  it('resolves transitive ancestry including diamonds and denies stale or missing inputs', () => {
    const leaf = capture(2, closed);
    const a = derived(3, leaf);
    const b = derived(4, leaf);
    const root = derived(5, a, b);
    expect(resolveLineage(root, [a, b, leaf])).toEqual({ ...closed, version: 1 });
    expect(resolveLineage(root, [a, b])).toBeNull();
    expect(resolveLineage(root, [a, b, { ...leaf, revision: 2 }])).toBeNull();
    expect(resolveLineage(root, [a, b, { ...leaf, policy: { ...closed, version: 3 } }])).toBeNull();
    expect(resolveLineage(root, [a, b, { ...leaf, state: 'deleted' }])).toBeNull();
    expect(resolveLineage(root, [a, b, { ...leaf, kind: 'secret' }])).toBeNull();
    expect(resolveLineage(root, [a, b, leaf, leaf])).toBeNull();
    expect(resolveLineage(root, [a, b, { ...leaf, profileId: id(8) }])).toBeNull();
  });
  it('rejects cycles and oversized ancestry', () => {
    const root = derived(2, capture(3));
    const other = derived(3, capture(2));
    expect(resolveLineage(root, [other])).toBeNull();
    expect(resolveLineage(root, Array.from({ length: 128 }, (_, i) => capture(i + 10)))).toBeNull();
  });
});
