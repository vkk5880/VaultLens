// Artifact/evidence consistency guard, not an authorization or provider-proof engine.
import { createHash } from 'node:crypto';
const hex = /^[a-f0-9]{64}$/;
const commitId = /^[a-f0-9]{40}$/;
const mandatory = ['ci', 'migrationRecovery', 'coreJourney', 'egress', 'hostedSmoke',
  'physicalChrome', 'appCheck', 'dependencyReview', 'rollback'];
const versionKeys = ['node', 'npm', 'firebaseSdk', 'backend', 'localModel', 'cloudModel',
  'schema', 'envelope', 'index', 'worker'];
const identityKeys = ['commit', 'artifactDigest', 'repositoryConfigDigest', 'offlineBuildId'];
const targetKeys = ['project', 'site', 'channel'];
const flagKeys = ['deviceOnlyDefault', 'monitoringBodies', 'optionalEnabled', 'f09'];
const safeText = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 256 && !/^(pending|unknown|not_run|not_started|blocked|fail|n\/a)$/i.test(value.trim());
const isDigest = value => typeof value === 'string' && hex.test(value);
const values = (object, keys) => keys.map(key => object?.[key]);

/** Fixed field order; bind each evidence row to the exact candidate configuration. */
export function candidateEvidenceContextDigest(manifest) {
  return createHash('sha256').update(JSON.stringify([
    manifest.version, values(manifest.identity, identityKeys),
    values(manifest.versions, versionKeys), values(manifest.target, targetKeys),
    manifest.rulesDigest, manifest.indexesDigest, manifest.publicConfigDigest,
    values(manifest.flags, flagKeys),
  ])).digest('hex');
}

export function validateReleaseEvidence(manifest, actual, expectedTarget) {
  if (!manifest || manifest.version !== 2 || !actual || !expectedTarget) throw new Error('Missing candidate evidence');
  if (typeof actual.commit !== 'string' || !commitId.test(actual.commit) || identityKeys.slice(1).some(key => !isDigest(actual[key]))) {
    throw new Error('Invalid actual artifact identity');
  }
  for (const key of identityKeys) {
    if (manifest.identity?.[key] !== actual[key]) throw new Error('Candidate identity mismatch: ' + key);
  }
  for (const key of versionKeys) {
    if (!safeText(manifest.versions?.[key])) throw new Error('Missing version evidence: ' + key);
  }
  for (const key of ['node', 'npm']) {
    if (manifest.versions[key] !== actual[key]) throw new Error('Toolchain identity mismatch: ' + key);
  }
  for (const key of targetKeys) {
    if (!safeText(expectedTarget[key]) || manifest.target?.[key] !== expectedTarget[key]) {
      throw new Error('Target identity mismatch: ' + key);
    }
  }
  if (!isDigest(manifest.rulesDigest) || !isDigest(manifest.indexesDigest) ||
      manifest.rulesDigest !== actual.rulesDigest || manifest.indexesDigest !== actual.indexesDigest) {
    throw new Error('Rules/index identity mismatch');
  }
  if (!isDigest(manifest.publicConfigDigest) || !isDigest(expectedTarget.publicConfigDigest) ||
      manifest.publicConfigDigest !== expectedTarget.publicConfigDigest) throw new Error('Public configuration identity missing or changed');
  if (manifest.flags?.deviceOnlyDefault !== true || manifest.flags?.monitoringBodies !== false ||
      manifest.flags?.optionalEnabled !== false) throw new Error('Baseline flags not closed');
  if (!['verified', 'blocked'].includes(manifest.flags?.f09)) throw new Error('F09 disposition missing');
  const contextDigest = candidateEvidenceContextDigest(manifest);
  const required = manifest.flags.f09 === 'verified' ? [...mandatory, 'searchGrounding', 'urlContext'] : mandatory;
  for (const id of required) {
    const row = manifest.evidence?.[id];
    if (row?.status !== 'PASS' || row.commit !== actual.commit ||
        row.artifactDigest !== actual.artifactDigest || row.contextDigest !== contextDigest || !safeText(row.reference) ||
        !safeText(row.environment) || !safeText(row.operator) ||
        typeof row.timestamp !== 'string' || !Number.isFinite(Date.parse(row.timestamp))) {
      throw new Error('Required candidate evidence missing: ' + id);
    }
  }
  if (!['PENDING_OWNER_APPROVAL', 'PENDING_GROUP_11'].includes(manifest.authorization)) {
    throw new Error('Automated evidence guard cannot issue release authorization');
  }
  return { candidateEvidence: 'consistent', f09Verified: manifest.flags.f09 === 'verified',
    releaseAuthorization: 'NOT_GRANTED' };
}
