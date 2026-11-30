// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getApps } from 'firebase/app';
import {
  isChromeExtensionOrigin,
  resolveExtensionHostPolicy,
} from '../../src/host/extension-policy';
import { createExtensionFirebaseHost } from '../../src/host/firebase-host';

const VALID_EXTENSION_ID = 'abcdefghijklmnopabcdefghijklmnop';
const VALID_EXTENSION_ORIGIN = `chrome-extension://${VALID_EXTENSION_ID}`;

const VALID_ENV: Readonly<Record<string, unknown>> = {
  VITE_FIREBASE_API_KEY: 'AIza' + 'C'.repeat(35),
  VITE_FIREBASE_APP_ID: '1:123456789012:web:0000000000000000000000',
  VITE_FIREBASE_PROJECT_ID: 'demo-vaultlens',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-vaultlens.firebaseapp.com',
  VITE_FIREBASE_ENV: 'prod',
  VITE_FIREBASE_PROD_PROJECT: 'demo-vaultlens',
  VITE_FIREBASE_RECAPTCHA_SITE_KEY: '6LeTestSiteKeyShouldBeIgnoredInMV3',
};

describe('EXT01.03 — chrome-extension:// Origin Policy & Inert Firebase Host (EC03)', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('validates exact [a-p]{32} chrome-extension:// origins and rejects malformed or non-extension origins', () => {
    expect(isChromeExtensionOrigin(VALID_EXTENSION_ORIGIN)).toBe(true);
    expect(isChromeExtensionOrigin('chrome-extension://' + 'p'.repeat(32))).toBe(true);

    // Reject uppercase, wrong length, out-of-range alphabet [q-z0-9], paths, queries, ports, and other schemes
    expect(isChromeExtensionOrigin('chrome-extension://' + 'A'.repeat(32))).toBe(false);
    expect(isChromeExtensionOrigin('chrome-extension://' + 'a'.repeat(31))).toBe(false);
    expect(isChromeExtensionOrigin('chrome-extension://' + 'a'.repeat(33))).toBe(false);
    expect(isChromeExtensionOrigin('chrome-extension://' + 'q'.repeat(32))).toBe(false);
    expect(isChromeExtensionOrigin('chrome-extension://' + 'a'.repeat(31) + '1')).toBe(false);
    expect(isChromeExtensionOrigin(`${VALID_EXTENSION_ORIGIN}/`)).toBe(false);
    expect(isChromeExtensionOrigin(`${VALID_EXTENSION_ORIGIN}/sidepanel.html`)).toBe(false);
    expect(isChromeExtensionOrigin(`${VALID_EXTENSION_ORIGIN}?x=1`)).toBe(false);
    expect(isChromeExtensionOrigin(`${VALID_EXTENSION_ORIGIN}:8080`)).toBe(false);
    expect(isChromeExtensionOrigin('https://evil.com')).toBe(false);
    expect(isChromeExtensionOrigin('file://')).toBe(false);
    expect(isChromeExtensionOrigin('file:///etc/passwd')).toBe(false);
    expect(isChromeExtensionOrigin('http://localhost:3000')).toBe(false);
    expect(isChromeExtensionOrigin('')).toBe(false);
  });

  it('resolves frozen host policy with forced empty siteKey, loopback test allowance, and disabled cold-boot fallback', () => {
    const emptyPolicy = resolveExtensionHostPolicy({}, VALID_EXTENSION_ORIGIN);
    expect(emptyPolicy.state).toBe('disabled');
    expect(emptyPolicy.siteKey).toBe('');
    expect(Object.isFrozen(emptyPolicy)).toBe(true);

    const evilPolicy = resolveExtensionHostPolicy(VALID_ENV, 'https://evil.com');
    expect(evilPolicy.state).toBe('disabled');
    if (evilPolicy.state === 'disabled') {
      expect(evilPolicy.reason).toBe('UNAUTHORIZED_ORIGIN');
    }
    expect(evilPolicy.authorizedOrigin).toBe(false);
    expect(evilPolicy.siteKey).toBe('');

    const filePolicy = resolveExtensionHostPolicy(VALID_ENV, 'file://');
    expect(filePolicy.state).toBe('disabled');
    expect(filePolicy.authorizedOrigin).toBe(false);

    const extPolicy = resolveExtensionHostPolicy(VALID_ENV, VALID_EXTENSION_ORIGIN);
    expect(extPolicy.state).toBe('ready');
    expect(extPolicy.siteKey).toBe('');
    expect(extPolicy.authorizedOrigin).toBe(true);
    expect(Object.isFrozen(extPolicy)).toBe(true);
    if (extPolicy.state === 'ready') {
      expect(extPolicy.projectId).toBe('demo-vaultlens');
      expect(extPolicy.environment).toBe('prod');
      expect(extPolicy.origin).toBe(VALID_EXTENSION_ORIGIN);
      expect(extPolicy.allowedOrigins).toEqual([VALID_EXTENSION_ORIGIN]);
    }

    const loopbackPolicy = resolveExtensionHostPolicy(VALID_ENV, 'http://127.0.0.1:4173');
    expect(loopbackPolicy.state).toBe('ready');
    expect(loopbackPolicy.siteKey).toBe('');
    expect(loopbackPolicy.authorizedOrigin).toBe(true);
  });

  it('boots inert with Device Only = true, zero network requests, and throws POLICY_DENIED until explicit opt-in', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('Unexpected fetch during cold boot');
    });
    const wsSpy = vi.fn(() => {
      throw new Error('Unexpected WebSocket during cold boot');
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('WebSocket', wsSpy);

    const host = createExtensionFirebaseHost({
      env: VALID_ENV,
      runtimeOrigin: VALID_EXTENSION_ORIGIN,
    });

    expect(host.isDeviceOnly()).toBe(true);
    expect(host.getActiveApp()).toBeNull();
    expect(getApps()).toHaveLength(0);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();

    await expect(host.acquireOnlineApp()).rejects.toThrow('POLICY_DENIED');
    expect(getApps()).toHaveLength(0);

    // Unauthorized origin remains denied even when Device Only is toggled off
    const unauthorizedHost = createExtensionFirebaseHost({
      env: VALID_ENV,
      runtimeOrigin: 'https://evil.com',
    });
    await unauthorizedHost.setDeviceOnly(false);
    await expect(unauthorizedHost.acquireOnlineApp()).rejects.toThrow('POLICY_DENIED');
  });

  it('lazily initializes a FirebaseApp when Device Only is false and tears it down immediately on re-enabling Device Only', async () => {
    const onTeardown = vi.fn();
    const host = createExtensionFirebaseHost({
      env: VALID_ENV,
      runtimeOrigin: VALID_EXTENSION_ORIGIN,
      onTeardown,
    });

    await host.setDeviceOnly(false);
    expect(host.isDeviceOnly()).toBe(false);

    const app = await host.acquireOnlineApp();
    expect(app.options.projectId).toBe('demo-vaultlens');
    expect(host.getActiveApp()).toBe(app);
    expect(getApps()).toContain(app);

    // Subsequent calls while online reuse the active app
    const sameApp = await host.acquireOnlineApp();
    expect(sameApp).toBe(app);

    // Switching Device Only back to true synchronously blocks new acquisitions and deletes FirebaseApp
    const lockPromise = host.setDeviceOnly(true);
    expect(host.isDeviceOnly()).toBe(true);
    expect(host.getActiveApp()).toBeNull();
    await expect(host.acquireOnlineApp()).rejects.toThrow('POLICY_DENIED');

    await lockPromise;
    expect(onTeardown).toHaveBeenCalledTimes(1);
    expect(getApps()).not.toContain(app);

    // Re-enabling online mode later can lazily acquire a fresh live FirebaseApp
    await host.setDeviceOnly(false);
    const reacquiredApp = await host.acquireOnlineApp();
    expect(reacquiredApp.options.projectId).toBe('demo-vaultlens');
    expect(getApps()).toContain(reacquiredApp);

    await host.teardownOnlineApp();
    expect(host.getActiveApp()).toBeNull();
    expect(getApps()).not.toContain(reacquiredApp);
  });
});
