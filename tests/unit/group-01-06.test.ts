import { describe, expect, it } from 'vitest';
import { record, validOffsets, matchesSource } from '../../src/core/contracts/domain';

const id = '123e4567-e89b-42d3-a456-426614174000';
const profileId = '123e4567-e89b-42d3-a456-426614174001';
const sample = {
  schemaVersion: 1, id, profileId, revision: 1, kind: 'note',
  policy: { storage: 'NORMAL', egress: 'NEVER', sync: 'NEVER', version: 1 },
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  state: 'active', origin: 'captured', lineage: [],
};

describe('domain', () => {
  it('rejects unknown fields, versions, invalid revisions and secret plaintext policy', () => {
    expect(record.safeParse(sample).success).toBe(true);
    for (const invalid of [
      { ...sample, schemaVersion: 2 }, { ...sample, revision: 0 },
      { ...sample, kind: 'secret' }, { ...sample, extra: true },
      { ...sample, origin: 'derived' }, { ...sample, updatedAt: 'invalid' },
    ]) expect(record.safeParse(invalid).success).toBe(false);
  });
  it('checks source revision and normalized UTF-16 boundaries', () => {
    const s = { id, profileId, revision: 1, policyVersion: 1 };
    expect(matchesSource(s, { ...s, revision: 2 })).toBe(false);
    expect(validOffsets('a😀b', 1, 3)).toBe(true);
    expect(validOffsets('a😀b', 1, 2)).toBe(false);
    expect(validOffsets('a😀b', 0, 5)).toBe(false);
  });
});
