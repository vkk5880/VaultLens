import { describe, expect, it } from 'vitest';
import { createWorkspaceRelease } from '../../src/core/knowledge/workspace-release';

const validEnv = {
  VITE_FIREBASE_ENV: 'dev',
  VITE_FIREBASE_DEV_PROJECT: 'vaultlens-dev-123',
  VITE_FIREBASE_STAGING_PROJECT: 'vaultlens-stg-123',
  VITE_FIREBASE_PROD_PROJECT: 'vaultlens-prd-123',
  VITE_FIREBASE_PROJECT_ID: 'vaultlens-dev-123',
  VITE_FIREBASE_API_KEY: 'AIzaSyA12345678901234567890123456789012',
  VITE_FIREBASE_APP_ID: '1:1234567890:web:abcdef123456',
  VITE_FIREBASE_AUTH_DOMAIN: 'vaultlens-dev-123.firebaseapp.com',
  VITE_FIREBASE_ORIGIN: 'https://vaultlens-dev-123.web.app',
  VITE_FIREBASE_APP_CHECK_SITE_KEY: '6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXjiZKhI',
  VITE_VAULTLENS_VERIFIED_MODELS: 'gemini-2.5-flash',
};

describe('createWorkspaceRelease fail-closed P0 composition', () => {
  it('stays completely inert on empty env with P0 local features active and P1/F09 disabled', () => {
    const release = createWorkspaceRelease({});
    expect(release.target.current()).toBe(false);
    expect(release.transportCurrent()).toBe(false);
    expect(release.teardownCurrent()).toBe(false);
    expect(release.current()).toBe(false);
    expect(release.backupCurrent?.()).toBe(false);
    expect(release.localSpeech).toBeUndefined();
    expect(release.localLanguage).toBeUndefined();
    expect(release.inference?.cloud).toBeUndefined();
    expect(release.inference?.device.preparedOffline()).toBe(false);
    expect(release.inference?.device.current()).toBe(false);
    expect(release.inference?.device.structured()).toBe(false);
    expect(release.inference?.contextChars).toBeGreaterThanOrEqual(4096);
    expect(release.inference?.contextChars).toBeLessThanOrEqual(32768);
    expect(release.inference?.deletionVerified()).toBe(true);
    expect(release.attachments?.current('original')).toBe(true);
    expect(release.attachments?.current('pdf')).toBe(true);
    expect(release.attachments?.current('analytics')).toBe(true);
    expect(release.attachments?.current('office')).toBe(false);
    expect(release.attachments?.current('ocr')).toBe(false);
    expect(release.attachments?.current('video')).toBe(false);
    expect(release.attachments?.current('image')).toBe(false);
  });

  it('keeps online cloud disabled even with valid public Firebase config unless explicitly verified', () => {
    const release = createWorkspaceRelease(validEnv);
    expect(release.target.current()).toBe(false);
    expect(release.transportCurrent()).toBe(false);
    expect(release.inference?.cloud).toBeUndefined();
  });

  it('activates only P0 cloud release when explicitly verified and keeps F09 and P1 off', () => {
    const release = createWorkspaceRelease({
      ...validEnv,
      VITE_VAULTLENS_ONLINE_VERIFIED: '1',
      VITE_VAULTLENS_PROVIDER_TERMS_VERIFIED: '1',
    });
    expect(release.target.current()).toBe(true);
    expect(release.transportCurrent()).toBe(true);
    expect(release.inference?.cloud).toBeDefined();
    expect(release.inference?.cloud?.current()).toBe(true);
    expect(release.inference?.cloud?.providerTerms()).toBe(true);
    expect(release.inference?.cloud?.web).toBeUndefined();
    expect(release.inference?.cloud?.media).toBeUndefined();
    expect(release.inference?.cloud?.aggregate).toBeUndefined();
    expect(release.current()).toBe(false);
    expect(release.backupCurrent?.()).toBe(false);
  });
});
