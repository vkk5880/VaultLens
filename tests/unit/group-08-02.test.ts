import { describe, expect, it } from 'vitest';
import { cloudFailure, projectPolicy } from '../../src/firebase/project-policy';
const config = {
 environment: 'prod', projects: { dev: 'vault-dev', staging: 'vault-stage', prod: 'vault-prod' },
 projectId: 'vault-prod', origin: 'https://vault.example', allowedOrigins: ['https://vault.example'],
 siteKey: 'synthetic-site-key-for-test',
};
describe('project policy', () => {
 it('requires separated projects and an exact authorized HTTPS origin', () => {
  expect(projectPolicy(config)).not.toBeNull();
  expect(projectPolicy({ ...config, origin: 'http://vault.example' })).toBeNull();
  expect(projectPolicy({ ...config, projectId: 'vault-dev' })).toBeNull();
  expect(projectPolicy({ ...config, projects: { ...config.projects, staging: 'vault-prod' } })).toBeNull();
  expect(projectPolicy({ ...config, debug: true })).toBeNull();
 });
 it('distinguishes attestation denial and quota without bypass', () => {
  expect(cloudFailure(401)).toBe('ATTESTATION_DENIED');
  expect(cloudFailure(403)).toBe('ATTESTATION_DENIED');
  expect(cloudFailure(429)).toBe('RATE_LIMITED');
 });
});
