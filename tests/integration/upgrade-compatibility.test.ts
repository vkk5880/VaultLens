import { expect, it } from 'vitest';
import { additiveUpgrade, schemaCompatible } from '../../src/core/storage/migration-gate';
import { KNOWLEDGE_SCHEMA_VERSION } from '../../src/core/storage/migrations';
import { updateStatus } from '../../src/sw/update-coordinator';

const idle = { acknowledged: true, activeJobs: 0, pendingWrites: 0, closed: false };
const range = { min: KNOWLEDGE_SCHEMA_VERSION, max: KNOWLEDGE_SCHEMA_VERSION };

it('permits only declared additive upgrades and refuses unknown schema ranges', () => {
  for (let from = 1; from <= KNOWLEDGE_SCHEMA_VERSION; from++) {
    expect(additiveUpgrade(from, KNOWLEDGE_SCHEMA_VERSION)).toBe(true);
  }
  expect(additiveUpgrade(0, KNOWLEDGE_SCHEMA_VERSION)).toBe(false);
  expect(additiveUpgrade(KNOWLEDGE_SCHEMA_VERSION, KNOWLEDGE_SCHEMA_VERSION + 1)).toBe(false);
  expect(schemaCompatible(KNOWLEDGE_SCHEMA_VERSION + 1, range)).toBe(false);
});
it('blocks worker replacement during active writes, missing acknowledgements or incompatible schema', () => {
  expect(updateStatus(true, KNOWLEDGE_SCHEMA_VERSION, range, [])).toBe('blocked-contexts');
  expect(updateStatus(true, KNOWLEDGE_SCHEMA_VERSION, range, [idle, { ...idle, acknowledged: false }])).toBe('blocked-contexts');
  expect(updateStatus(true, KNOWLEDGE_SCHEMA_VERSION, range, [idle, { ...idle, pendingWrites: 1 }])).toBe('blocked-jobs');
  expect(updateStatus(true, KNOWLEDGE_SCHEMA_VERSION, range, [{ ...idle, activeJobs: 1 }])).toBe('blocked-jobs');
  expect(updateStatus(true, KNOWLEDGE_SCHEMA_VERSION + 1, range, [idle])).toBe('blocked-schema');
  expect(updateStatus(true, KNOWLEDGE_SCHEMA_VERSION, range, [idle])).toBe('close-tabs');
  expect(updateStatus(true, KNOWLEDGE_SCHEMA_VERSION, range, [{ ...idle, closed: true }])).toBe('waiting');
});
