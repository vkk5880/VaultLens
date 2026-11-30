// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppProps } from '@web/app/App';
import { LocalWorkspace } from '@web/core/knowledge/local-workspace';
import {
  EXTENSION_WORKER_NAMES,
  resolveExtensionWorkerUrl,
  type ExtensionWorkerName,
} from '../../src/host/worker-urls';
import { createExtensionWorkspaceRelease } from '../../src/host/extension-release';

const TEST_EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const OTHER_EXT_ID = 'ponmlkjihgfedcbaponmlkjihgfedcba';

describe('EXT01.04 — Local Worker URL Resolver & Offline WorkspaceRelease Adapter', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  beforeEach(() => {
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalChrome !== undefined) {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    } else {
      delete (globalThis as { chrome?: unknown }).chrome;
    }
  });

  it('resolves all packaged worker URLs via chrome.runtime.getURL when running in MV3', () => {
    const getURL = vi.fn((path: string) => `chrome-extension://${TEST_EXT_ID}/${path.replace(/^\/+/, '')}`);
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: TEST_EXT_ID,
        getURL,
      },
    };

    const expectedWorkers: readonly ExtensionWorkerName[] = [
      'csv',
      'pdf',
      'office',
      'image',
      'analytics',
      'sqlite',
      'embeddings',
      'persistent-index',
    ];
    expect(EXTENSION_WORKER_NAMES).toEqual(expectedWorkers);

    for (const workerName of expectedWorkers) {
      const url = resolveExtensionWorkerUrl(workerName);
      expect(url).toBe(`chrome-extension://${TEST_EXT_ID}/workers/${workerName}.worker.js`);
    }
    expect(getURL).toHaveBeenCalledTimes(expectedWorkers.length);
  });

  it('falls back cleanly to relative ./workers/*.worker.js URLs in non-extension jsdom environments without http(s) URLs', () => {
    for (const workerName of EXTENSION_WORKER_NAMES) {
      const url = resolveExtensionWorkerUrl(workerName);
      expect(url).toBe(`./workers/${workerName}.worker.js`);
      expect(url.startsWith('http:')).toBe(false);
      expect(url.startsWith('https:')).toBe(false);
    }
  });

  it('rejects cross-origin extension URLs, external http/https CDNs, blob/data schemes, and unknown worker names', () => {
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: TEST_EXT_ID,
        getURL: (path: string) => `chrome-extension://${OTHER_EXT_ID}/${path}`,
      },
    };
    expect(() => resolveExtensionWorkerUrl('csv')).toThrow(/cross-origin|origin|extension/i);

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: TEST_EXT_ID,
        getURL: (path: string) => `https://cdn.example.com/${path}`,
      },
    };
    expect(() => resolveExtensionWorkerUrl('pdf')).toThrow(/protocol|scheme|external|invalid/i);

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: TEST_EXT_ID,
        getURL: (path: string) => `http://localhost:3000/${path}`,
      },
    };
    expect(() => resolveExtensionWorkerUrl('analytics')).toThrow(/protocol|scheme|external|invalid/i);

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: TEST_EXT_ID,
        getURL: () => `blob:chrome-extension://${TEST_EXT_ID}/1234-5678`,
      },
    };
    expect(() => resolveExtensionWorkerUrl('sqlite')).toThrow(/protocol|scheme|blob|invalid/i);

    expect(() =>
      resolveExtensionWorkerUrl('csv', {
        candidateUrl: 'https://evil.example/workers/csv.worker.js',
      }),
    ).toThrow();

    expect(() =>
      resolveExtensionWorkerUrl('unknown-worker' as unknown as ExtensionWorkerName),
    ).toThrow(/unknown/i);
  });

  it('creates an offline-ready WorkspaceRelease preserving Device Only startup with zero network or SW registration calls', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      throw new Error('UNEXPECTED_NETWORK_EGRESS');
    });
    const registerSwSpy = vi.fn();
    Object.defineProperty(globalThis.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        register: registerSwSpy,
        getRegistration: vi.fn(),
      },
    });
    Object.defineProperty(globalThis.navigator, 'locks', {
      configurable: true,
      value: {
        request: async (
          _name: string,
          optionsOrCallback: unknown,
          maybeCallback?: (lock: { name: string; mode: 'exclusive' }) => Promise<unknown>,
        ) => {
          const callback =
            typeof optionsOrCallback === 'function'
              ? (optionsOrCallback as (lock: { name: string; mode: 'exclusive' }) => Promise<unknown>)
              : maybeCallback;
          return callback ? await callback({ name: _name, mode: 'exclusive' }) : undefined;
        },
      },
    });

    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: TEST_EXT_ID,
        getURL: (path: string) => `chrome-extension://${TEST_EXT_ID}/${path.replace(/^\/+/, '')}`,
      },
    };

    const hostRelease = createExtensionWorkspaceRelease({
      VITE_FIREBASE_APP_CHECK_SITE_KEY: 'should-be-cleared-in-mv3-extension',
    });

    const appPropsCheck: AppProps = {
      release: hostRelease.release,
      transitionVerified: hostRelease.transitionVerified,
      recoveryVerified: hostRelease.recoveryVerified,
    };
    expect(appPropsCheck.release).toBe(hostRelease.release);

    expect(hostRelease.surfaceOrigin).toBe(`chrome-extension://${TEST_EXT_ID}`);
    expect(hostRelease.release.target.project.siteKey).toBe('');
    expect(hostRelease.transitionVerified()).toBe(true);
    expect(hostRelease.recoveryVerified()).toBe(true);
    expect(hostRelease.release.backupCurrent?.()).toBe(true);

    const disabledBackupRelease = createExtensionWorkspaceRelease({
      VITE_VAULTLENS_BACKUP_VERIFIED: 'false',
    });
    expect(disabledBackupRelease.recoveryVerified()).toBe(false);

    // Cold-boot Device Only invariants
    expect(hostRelease.release.current()).toBe(false);
    expect(hostRelease.release.target.current()).toBe(false);
    expect(hostRelease.release.transportCurrent()).toBe(false);
    expect(hostRelease.release.teardownCurrent()).toBe(false);
    expect(hostRelease.release.authDestination).toBe('');
    expect(hostRelease.release.firestoreDestination).toBe('');

    // Local disk packaged capabilities available immediately without SW caching
    expect(hostRelease.release.attachments?.current('original')).toBe(true);
    expect(hostRelease.release.attachments?.current('pdf')).toBe(true);
    expect(hostRelease.release.attachments?.current('analytics')).toBe(true);
    expect(hostRelease.release.attachments?.current('office')).toBe(true);
    expect(hostRelease.release.markdownEditor?.current()).toBe(true);

    const workspace = await LocalWorkspace.open(
      () => {},
      () => {},
      undefined,
      () => undefined,
      hostRelease.transitionVerified,
      hostRelease.recoveryVerified,
      hostRelease.release,
    );
    try {
      expect(workspace.onlineAllowed).toBe(false);
      expect(workspace.vaultMovesEnabled).toBe(true);
      expect(workspace.recoveryEnabled).toBe(true);
      expect(workspace.attachmentAvailable('analytics')).toBe(true);
    } finally {
      workspace.close();
    }

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(registerSwSpy).not.toHaveBeenCalled();
  });

  it('supports chrome-extension:// runtime origins when Firebase and online flags are explicitly configured while keeping siteKey empty', () => {
    (globalThis as { chrome?: unknown }).chrome = {
      runtime: {
        id: TEST_EXT_ID,
        getURL: (path: string) => `chrome-extension://${TEST_EXT_ID}/${path.replace(/^\/+/, '')}`,
      },
    };

    const onlineRelease = createExtensionWorkspaceRelease({
      VITE_FIREBASE_API_KEY: 'AIza' + 'C'.repeat(35),
      VITE_FIREBASE_APP_ID: '1:123456789012:web:0000000000000000000000',
      VITE_FIREBASE_PROJECT_ID: 'demo-vaultlens',
      VITE_FIREBASE_AUTH_DOMAIN: 'demo-vaultlens.firebaseapp.com',
      VITE_FIREBASE_ENV: 'prod',
      VITE_FIREBASE_PROD_PROJECT: 'demo-vaultlens',
      VITE_VAULTLENS_VERIFIED_MODELS: 'gemini-2.5-flash',
      VITE_VAULTLENS_ONLINE_VERIFIED: 'true',
      VITE_VAULTLENS_SYNC_VERIFIED: 'true',
      VITE_FIREBASE_APP_CHECK_SITE_KEY: '6LeShouldStillBeCleared',
    });

    expect(onlineRelease.release.target.project.origin).toBe(`chrome-extension://${TEST_EXT_ID}`);
    expect(onlineRelease.release.target.project.allowedOrigins).toEqual([
      `chrome-extension://${TEST_EXT_ID}`,
    ]);
    expect(onlineRelease.release.target.project.siteKey).toBe('');
    expect(onlineRelease.release.target.current()).toBe(true);
    expect(onlineRelease.release.current()).toBe(true);
    expect(onlineRelease.release.inference?.cloud?.current()).toBe(true);
  });
});
