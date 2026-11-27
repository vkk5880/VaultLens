import { expect, it } from 'vitest';
import { validateReleaseEvidence } from './release-evidence.mjs';

const digest = 'a'.repeat(64);
const actual = { commit: 'b'.repeat(40), artifactDigest: digest, repositoryConfigDigest: digest,
  offlineBuildId: digest, rulesDigest: digest, indexesDigest: digest, node: 'v22.16.0', npm: '10.9.2' };
const target = { project: 'demo-synthetic', site: 'synthetic-site', channel: 'synthetic-preview', publicConfigDigest: digest };
function fixture() {
  const evidence = Object.fromEntries(['ci', 'migrationRecovery', 'coreJourney', 'egress', 'hostedSmoke',
    'physicalChrome', 'appCheck', 'dependencyReview', 'rollback'].map(id => [id, {
      status: 'PASS', commit: actual.commit, artifactDigest: digest, reference: 'synthetic test reference',
      environment: 'test fixture only', operator: 'synthetic', timestamp: '2026-11-27T00:00:00Z',
    }]));
  return { version: 1, identity: { ...actual }, versions: {
    node: actual.node, npm: actual.npm, firebaseSdk: 'test-sdk', backend: 'test-backend',
    localModel: 'test-local', cloudModel: 'test-cloud', schema: '3', envelope: '1', index: '1', worker: '1',
  }, target: { ...target }, rulesDigest: digest, indexesDigest: digest, publicConfigDigest: digest,
  flags: { deviceOnlyDefault: true, monitoringBodies: false, optionalEnabled: false, f09: 'blocked' },
  evidence, authorization: 'PENDING_GROUP_11' };
}
it('separates consistent synthetic evidence from actual release authorization', () => {
  expect(validateReleaseEvidence(fixture(), actual, target)).toEqual({
    candidateEvidence: 'consistent', fullP0Eligible: false, releaseAuthorization: 'NOT_GRANTED',
  });
});
it('rejects changed identity, target, missing evidence and unsafe flags', () => {
  const manifest = fixture();
  expect(() => validateReleaseEvidence({ ...manifest, identity: { ...manifest.identity, commit: 'c'.repeat(40) } }, actual, target)).toThrow();
  expect(() => validateReleaseEvidence(manifest, actual, { ...target, channel: 'different' })).toThrow();
  expect(() => validateReleaseEvidence({ ...manifest, evidence: {} }, actual, target)).toThrow();
  expect(() => validateReleaseEvidence({ ...manifest, flags: { ...manifest.flags, optionalEnabled: true } }, actual, target)).toThrow();
  expect(() => validateReleaseEvidence({ ...manifest, authorization: 'PASS' }, actual, target)).toThrow();
});
