import { expect, it } from 'vitest';
import { candidateEvidenceContextDigest, validateReleaseEvidence } from './release-evidence.mjs';

const digest = 'a'.repeat(64);
const actual = { commit: 'b'.repeat(40), artifactDigest: digest, repositoryConfigDigest: digest,
  offlineBuildId: digest, rulesDigest: digest, indexesDigest: digest, node: 'v24.22.3', npm: '11.19.1' };
const target = { project: 'demo-synthetic', site: 'synthetic-site', channel: 'synthetic-preview', publicConfigDigest: digest };
function fixture() {
  const evidence = Object.fromEntries(['ci', 'migrationRecovery', 'coreJourney', 'egress', 'hostedSmoke',
    'physicalChrome', 'appCheck', 'dependencyReview', 'rollback'].map(id => [id, {
      status: 'PASS', commit: actual.commit, artifactDigest: digest, reference: 'synthetic test reference',
      environment: 'test fixture only', operator: 'synthetic', timestamp: '2026-11-27T00:00:00Z',
    }]));
  const manifest = { version: 2, identity: { ...actual }, versions: {
    node: actual.node, npm: actual.npm, firebaseSdk: 'test-sdk', backend: 'test-backend',
    localModel: 'test-local', cloudModel: 'test-cloud', schema: '3', envelope: '1', index: '1', worker: '1',
  }, target: { ...target }, rulesDigest: digest, indexesDigest: digest, publicConfigDigest: digest,
  flags: { deviceOnlyDefault: true, monitoringBodies: false, optionalEnabled: false, f09: 'blocked' },
  evidence, authorization: 'PENDING_GROUP_11' };
  const contextDigest = candidateEvidenceContextDigest(manifest);
  for (const row of Object.values(evidence)) row.contextDigest = contextDigest;
  return manifest;
}
it('separates consistent synthetic evidence from actual release authorization', () => {
  expect(validateReleaseEvidence(fixture(), actual, target)).toEqual({
    candidateEvidence: 'consistent', f09Verified: false, releaseAuthorization: 'NOT_GRANTED',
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

it('rejects evidence reused with different config, target, model or rules', () => {
  const manifest = fixture();
  const otherDigest = 'c'.repeat(64);
  expect(() => validateReleaseEvidence({ ...manifest, publicConfigDigest: otherDigest },
    actual, { ...target, publicConfigDigest: otherDigest })).toThrow('Required candidate evidence missing');
  expect(() => validateReleaseEvidence({ ...manifest, target: { ...target, channel: 'new-preview' } },
    actual, { ...target, channel: 'new-preview' })).toThrow('Required candidate evidence missing');
  expect(() => validateReleaseEvidence({ ...manifest, versions: { ...manifest.versions, cloudModel: 'other-model' } },
    actual, target)).toThrow('Required candidate evidence missing');
  expect(() => validateReleaseEvidence({ ...manifest, rulesDigest: otherDigest },
    { ...actual, rulesDigest: otherDigest }, target)).toThrow('Required candidate evidence missing');
});

it('requires both Search and URL Context evidence for verified F09', () => {
  const manifest = fixture();
  manifest.flags.f09 = 'verified';
  const contextDigest = candidateEvidenceContextDigest(manifest);
  for (const row of Object.values(manifest.evidence)) row.contextDigest = contextDigest;
  expect(() => validateReleaseEvidence(manifest, actual, target)).toThrow('searchGrounding');
  manifest.evidence.searchGrounding = { ...manifest.evidence.coreJourney, reference: 'synthetic Search proof' };
  expect(() => validateReleaseEvidence(manifest, actual, target)).toThrow('urlContext');
  manifest.evidence.urlContext = { ...manifest.evidence.coreJourney, reference: 'synthetic URL proof' };
  expect(validateReleaseEvidence(manifest, actual, target).f09Verified).toBe(true);
});

it('rejects obsolete manifests and placeholder evidence', () => {
  const manifest = fixture();
  expect(() => validateReleaseEvidence({ ...manifest, version: 1 }, actual, target)).toThrow();
  manifest.evidence.ci.reference = '  PENDING  ';
  expect(() => validateReleaseEvidence(manifest, actual, target)).toThrow('Required candidate evidence missing');
});
