import { describe, expect, it, vi } from 'vitest';
import { validateFirebaseConfig, readFirebaseConfig } from '../../src/firebase/config';
import { bootstrapFirebase } from '../../src/firebase/bootstrap';

const input = {
  mode: 'dev', devProject: 'vaultlens-dev', prodProject: 'vaultlens-prod',
  config: { apiKey: 'AIza' + 'A'.repeat(35), appId: '1:123:web:abcdef', projectId: 'vaultlens-dev', authDomain: 'vaultlens-dev.firebaseapp.com' },
};
const init = vi.hoisted(() => vi.fn(() => ({ name: 'vaultlens-capability' })));
vi.mock('firebase/app', () => ({ initializeApp: init }));

describe('Firebase config', () => {
  it('fails closed on missing or wrong project', () => {
    expect(validateFirebaseConfig({})).toEqual({ state: 'disabled', reason: 'INVALID_CONFIG' });
    expect(validateFirebaseConfig({ ...input, mode: 'prod' })).toEqual({ state: 'disabled', reason: 'PROJECT_MISMATCH' });
    expect(validateFirebaseConfig({ ...input, config: { ...input.config, secret: 'private' } }).state).toBe('disabled');
  });
  it('requires explicit action and initializes only once', async () => {
    const config = validateFirebaseConfig(input);
    expect(config.state).toBe('configured');
    expect(init).not.toHaveBeenCalled();
    expect(await bootstrapFirebase(config, 'denied')).toEqual({ state: 'disabled', reason: 'NOT_AUTHORIZED' });
    await Promise.all([bootstrapFirebase(config, 'explicit-capability-probe'), bootstrapFirebase(config, 'explicit-capability-probe')]);
    expect(init).toHaveBeenCalledTimes(1);
  });
});

it('rejects same-project aliases and malformed public identifiers', () => {
  expect(validateFirebaseConfig({ ...input, prodProject: input.devProject }).state).toBe('disabled');
  expect(validateFirebaseConfig({ ...input, config: { ...input.config, appId: 'invalid' } }).state).toBe('disabled');
  expect(validateFirebaseConfig({ ...input, config: { ...input.config, authDomain: 'example.test' } }).state).toBe('disabled');
  expect(readFirebaseConfig({ VITE_FIREBASE_API_KEY: 'private-invalid' })).toEqual({ state: 'disabled', reason: 'INVALID_CONFIG' });
});

it('accepts only an independent staging project and its matching public identifiers', () => {
  const staging = {
    ...input, mode: 'staging', stagingProject: 'vaultlens-stage',
    config: { ...input.config, projectId: 'vaultlens-stage', authDomain: 'vaultlens-stage.firebaseapp.com' },
  };
  expect(validateFirebaseConfig(staging).state).toBe('configured');
  expect(validateFirebaseConfig({ ...staging, stagingProject: undefined }).state).toBe('disabled');
  expect(validateFirebaseConfig({ ...staging, stagingProject: input.devProject }).state).toBe('disabled');
  expect(validateFirebaseConfig({ ...staging, config: input.config }).state).toBe('disabled');
  expect(readFirebaseConfig({
    VITE_FIREBASE_ENV: 'staging',
    VITE_FIREBASE_DEV_PROJECT: staging.devProject,
    VITE_FIREBASE_STAGING_PROJECT: staging.stagingProject,
    VITE_FIREBASE_PROD_PROJECT: staging.prodProject,
    VITE_FIREBASE_PROJECT_ID: staging.config.projectId,
    VITE_FIREBASE_API_KEY: staging.config.apiKey,
    VITE_FIREBASE_APP_ID: staging.config.appId,
    VITE_FIREBASE_AUTH_DOMAIN: staging.config.authDomain,
  }).state).toBe('configured');
});
