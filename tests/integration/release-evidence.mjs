// Artifact/evidence consistency guard, not an authorization or provider-proof engine.
const hex = /^[a-f0-9]{64}$/;
const commitId = /^[a-f0-9]{40}$/;
const mandatory = ['ci', 'migrationRecovery', 'coreJourney', 'egress', 'hostedSmoke',
  'physicalChrome', 'appCheck', 'dependencyReview', 'rollback'];
const versionKeys = ['node', 'npm', 'firebaseSdk', 'backend', 'localModel', 'cloudModel',
  'schema', 'envelope', 'index', 'worker'];
const identityKeys = ['commit', 'artifactDigest', 'repositoryConfigDigest', 'offlineBuildId'];
const safeText = value => typeof value === 'string' && value.trim().length > 0 &&
  value.length <= 256 && !/^(pending|unknown|not_run|blocked)$/i.test(value);

export function validateReleaseEvidence(manifest, actual, expectedTarget) {
  if (!manifest || manifest.version !== 1 || !actual || !expectedTarget) throw new Error('Missing candidate evidence');
  if (!commitId.test(actual.commit) || identityKeys.slice(1).some(key => !hex.test(actual[key]))) {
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
  for (const key of ['project', 'site', 'channel']) {
    if (!safeText(expectedTarget[key]) || manifest.target?.[key] !== expectedTarget[key]) {
      throw new Error('Target identity mismatch: ' + key);
    }
  }
  if (!hex.test(manifest.rulesDigest) || !hex.test(manifest.indexesDigest) ||
      manifest.rulesDigest !== actual.rulesDigest || manifest.indexesDigest !== actual.indexesDigest) {
    throw new Error('Rules/index identity mismatch');
  }
  if (!hex.test(manifest.publicConfigDigest) || !hex.test(expectedTarget.publicConfigDigest) ||
      manifest.publicConfigDigest !== expectedTarget.publicConfigDigest) throw new Error('Public configuration identity missing or changed');
  if (manifest.flags?.deviceOnlyDefault !== true || manifest.flags?.monitoringBodies !== false ||
      manifest.flags?.optionalEnabled !== false) throw new Error('Baseline flags not closed');
  if (!['verified', 'blocked'].includes(manifest.flags?.f09)) throw new Error('F09 disposition missing');
  for (const id of mandatory) {
    const row = manifest.evidence?.[id];
    if (row?.status !== 'PASS' || row.commit !== actual.commit ||
        row.artifactDigest !== actual.artifactDigest || !safeText(row.reference) ||
        !safeText(row.environment) || !safeText(row.operator) ||
        typeof row.timestamp !== 'string' || !Number.isFinite(Date.parse(row.timestamp))) {
      throw new Error('Required candidate evidence missing: ' + id);
    }
  }
  if (manifest.authorization !== 'PENDING_GROUP_11') {
    throw new Error('Group 09 cannot issue release authorization');
  }
  return { candidateEvidence: 'consistent', fullP0Eligible: manifest.flags.f09 === 'verified',
    releaseAuthorization: 'NOT_GRANTED' };
}
