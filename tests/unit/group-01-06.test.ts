import { describe, expect, it } from 'vitest';
import { record, validOffsets, matchesSource, source, dateOnly, resolveSource } from '../../src/core/contracts/domain';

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

describe('contextual provenance', () => {
  it('rejects invalid calendar dates, time zones and source fields', () => {
    expect(dateOnly.safeParse({ date: '2026-02-28', zone: 'Asia/Kolkata' }).success).toBe(true);
    expect(dateOnly.safeParse({ date: '2026-02-30', zone: 'UTC' }).success).toBe(false);
    expect(dateOnly.safeParse({ date: '2026-02-28', zone: 'unknown' }).success).toBe(false);
    const value = { id, profileId, revision: 1, policyVersion: 1 };
    expect(source.safeParse({ ...value, page: 0 }).success).toBe(false);
    expect(source.safeParse({ ...value, chunkVersion: 0 }).success).toBe(false);
    expect(source.safeParse({ ...value, offsets: { start: 4, end: 2 } }).success).toBe(false);
    expect(record.safeParse({ ...sample, revision: Number.MAX_SAFE_INTEGER + 1 }).success).toBe(false);
    expect(record.safeParse({ ...sample, effective: { from: sample.updatedAt, to: sample.createdAt } }).success).toBe(false);
  });
  it('requires current profile, revision, policy and authorized exact offsets', () => {
    const current = record.parse(sample);
    const value = { id, profileId, revision: 1, policyVersion: 1, offsets: { start: 1, end: 3 } };
    expect(resolveSource(value, [value], current, 'a😀b')).toEqual(value);
    expect(resolveSource(value, [], current, 'a😀b')).toBeNull();
    expect(resolveSource(value, [value], { ...current, revision: 2 }, 'a😀b')).toBeNull();
    expect(resolveSource(value, [value], { ...current, state: 'deleted' }, 'a😀b')).toBeNull();
    expect(resolveSource(value, [value], current, 'a')).toBeNull();
    expect(resolveSource({ ...value, profileId: id }, [value], current, 'a😀b')).toBeNull();
    expect(resolveSource(value, [value], { ...current, kind: 'secret' }, 'a😀b')).toBeNull();
  });
});
