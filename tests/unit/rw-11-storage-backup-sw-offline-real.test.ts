// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupPanel } from '../../src/components/BackupPanel';
import { OfflineSetup } from '../../src/components/OfflineSetup';
import { WorkspaceStorage } from '../../src/components/WorkspaceStorage';
import type { LocalWorkspace } from '../../src/core/knowledge/local-workspace';
import { createStaticSetupLease, STATIC_SETUP_KEY } from '../../src/core/policy/static-setup';
import { BackupExports } from '../../src/core/storage/backup-export';
import { DEVICE_ONLY, KnowledgeDb, POLICY_EPOCH } from '../../src/core/storage/db';
import { restoreNormalBackup } from '../../src/core/storage/restore-normal';
import { inspectBackup, verifyBackup } from '../../src/core/storage/restore';
import { normalRecord } from '../../src/core/storage/schema';
import { cacheName, readManifest, READY_PATH, SHELL_PATH } from '../../src/sw/cache-manifest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setControlledValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    input instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

function makeLockStub() {
  return {
    request: (
      _name: string,
      second: unknown,
      third?: (lock: unknown) => Promise<unknown>,
    ) =>
      typeof second === 'function'
        ? (second as (lock: unknown) => Promise<unknown>)({})
        : third!({}),
  };
}

describe('rw-11 real-life storage, .vlbak backup/restore, and offline SW', () => {
  const originalStorage = Object.getOwnPropertyDescriptor(navigator, 'storage');
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks');
  const originalServiceWorker = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
  const originalBlobArrayBuffer = Object.getOwnPropertyDescriptor(Blob.prototype, 'arrayBuffer');

  beforeEach(() => {
    vi.stubGlobal('isSecureContext', true);
    if (typeof Blob.prototype.arrayBuffer !== 'function') {
      Object.defineProperty(Blob.prototype, 'arrayBuffer', {
        configurable: true,
        value: function arrayBuffer(this: Blob) {
          return new Promise<ArrayBuffer>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(reader.result as ArrayBuffer);
            reader.onerror = () => reject(reader.error ?? new Error('READ_FAILED'));
            reader.readAsArrayBuffer(this);
          });
        },
      });
    }
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: makeLockStub(),
    });
    Object.defineProperty(navigator, 'storage', {
      configurable: true,
      value: {
        estimate: vi.fn(async () => ({ usage: 4096, quota: 256 * 1024 * 1024 })),
        persisted: vi.fn(async () => false),
        persist: vi.fn(async () => true),
      },
    });
  });

  afterEach(async () => {
    document.body.replaceChildren();
    if (originalStorage) Object.defineProperty(navigator, 'storage', originalStorage);
    else Reflect.deleteProperty(navigator, 'storage');
    if (originalLocks) Object.defineProperty(navigator, 'locks', originalLocks);
    else Reflect.deleteProperty(navigator, 'locks');
    if (originalServiceWorker) Object.defineProperty(navigator, 'serviceWorker', originalServiceWorker);
    else Reflect.deleteProperty(navigator, 'serviceWorker');
    if (originalBlobArrayBuffer) Object.defineProperty(Blob.prototype, 'arrayBuffer', originalBlobArrayBuffer);
    else Reflect.deleteProperty(Blob.prototype, 'arrayBuffer');
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await KnowledgeDb.delete('vaultlens-knowledge');
  });

  it('exports a real .vlbak archive via DOM download, restores it into a clean store, and rejects tampered/wrong-password/conflicting restores', async () => {
    await KnowledgeDb.delete('vaultlens-knowledge');
    const sourceDb = new KnowledgeDb();
    await sourceDb.open();
    const sourceProfile = crypto.randomUUID();
    const targetProfile = crypto.randomUUID();
    const noteId = crypto.randomUUID();
    const namespace = crypto.randomUUID();
    const note = normalRecord.parse({
      metadata: {
        schemaVersion: 1,
        id: noteId,
        profileId: sourceProfile,
        revision: 1,
        kind: 'note',
        policy: { storage: 'NORMAL', egress: 'CIPHERTEXT_ONLY', sync: 'NEVER', version: 1 },
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        state: 'active',
        origin: 'captured',
        lineage: [],
      },
      payload: {
        title: 'Tax Checklist',
        tags: ['finance'],
        capturedAt: '2026-01-01T00:00:00.000Z',
        mime: null,
        hash: null,
        fields: { text: 'W-2 and 1099 statements' },
      },
    });

    await sourceDb.settings.bulkPut([
      { key: POLICY_EPOCH, value: 1 },
      { key: DEVICE_ONLY, value: false },
    ]);
    await sourceDb.normalRecords.put({
      profileId: sourceProfile,
      id: noteId,
      value: note,
      policyEpoch: 1,
    });

    let exportedBlob: Blob | undefined;
    const origCreateObjectUrl = URL.createObjectURL;
    const origRevokeObjectUrl = URL.revokeObjectURL;
    URL.createObjectURL = vi.fn((blob: Blob | MediaSource) => {
      exportedBlob = blob as Blob;
      return 'blob:vlbak-download';
    });
    URL.revokeObjectURL = vi.fn();
    let clickedDownload = '';
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        clickedDownload = this.download;
      });

    try {
      const exports = new BackupExports(sourceDb);
      const controller = new AbortController();
      const ctx = {
        operationId: crypto.randomUUID(),
        profileId: sourceProfile,
        policyEpoch: 1,
        configVersion: 1,
        capabilityVersion: 1,
        purpose: 'export' as const,
        deadline: performance.now() + 60000,
        signal: controller.signal,
      };
      const authority = {
        current: () => true,
        scope: () => ({
          strict: 'ONLINE_ALLOWED' as const,
          vaultUnlocked: false,
          chatLocalOnly: true,
          humanConfirmed: true,
          publicReviewed: false,
          capabilityVerified: true,
          ciphertextVerified: true,
          ciphertextOptIn: true,
        }),
      };

      const effect = await exports.prepare(
        ctx,
        [{ id: noteId, revision: 1 }],
        'correct-backup-passphrase',
        authority,
        { tier: 'NORMAL', namespace, includeHistory: false },
      );

      const adapter = exports.adapter();
      const outcome = await adapter.begin(effect, controller.signal);
      expect(outcome).toEqual(expect.objectContaining({ status: 'complete' }));
      expect(clickSpy).toHaveBeenCalledTimes(1);
      expect(clickedDownload).toBe('vaultlens-encrypted-backup.vlbak');
      expect(exportedBlob).toBeDefined();

      const header = await inspectBackup(exportedBlob!);
      expect(header).toEqual({ namespace, tier: 'NORMAL' });

      // Tampered or wrong password fails closed
      await expect(
        verifyBackup(exportedBlob!, 'wrong-passphrase', namespace, 'NORMAL', () => true),
      ).rejects.toThrow('POLICY_DENIED');
      const rawBytes = new Uint8Array(await exportedBlob!.arrayBuffer());
      rawBytes[rawBytes.length - 1] = (rawBytes[rawBytes.length - 1] ?? 0) ^ 0xff;
      await expect(
        verifyBackup(new Blob([rawBytes]), 'correct-backup-passphrase', namespace, 'NORMAL', () => true),
      ).rejects.toThrow('POLICY_DENIED');

      // Restore into clean target profile
      await sourceDb.normalRecords.clear();
      await sourceDb.settings.put({ key: DEVICE_ONLY, value: true });
      const restoreCtx = {
        ...ctx,
        operationId: crypto.randomUUID(),
        profileId: targetProfile,
        purpose: 'mutate' as const,
      };
      const restored = await restoreNormalBackup(
        sourceDb,
        restoreCtx,
        exportedBlob!,
        'correct-backup-passphrase',
        namespace,
        {
          current: () => true,
          approve: async (_c, count, conflicts) => count === 1 && conflicts === 0,
        },
      );
      expect(restored.count).toBe(1);
      expect(restored.tombstones).toBe(0);

      const savedRow = await sourceDb.normalRecords.get([targetProfile, noteId]);
      expect(savedRow?.value.payload.title).toBe('Tax Checklist');
      expect(savedRow?.value.metadata.policy.egress).toBe('NEVER');

      // Re-restoring the same archive fails closed on conflict (epoch bumped)
      const secondRestoreCtx = {
        ...restoreCtx,
        operationId: crypto.randomUUID(),
        policyEpoch: restored.policyEpoch,
      };
      await expect(
        restoreNormalBackup(
          sourceDb,
          secondRestoreCtx,
          exportedBlob!,
          'correct-backup-passphrase',
          namespace,
          {
            current: () => true,
            approve: async () => true,
          },
        ),
      ).rejects.toThrow('CONFLICT');
    } finally {
      URL.createObjectURL = origCreateObjectUrl;
      URL.revokeObjectURL = origRevokeObjectUrl;
      sourceDb.close();
    }
  }, 20000);

  it('displays accurate human-friendly workspace metrics in WorkspaceStorage and specific conflict messages on restore', async () => {
    const workspace = {
      recoveryEnabled: true,
      onlineAllowed: false,
      storageActivity: vi.fn(async () => [{ outcome: 'denied' as const, timestamp: 1_700_000_000_000 }]),
      syncSubscribe: vi.fn(() => () => {}),
      list: vi.fn(async () => ({
        partial: false,
        records: [
          {
            metadata: { kind: 'note' },
            payload: { fields: { text: 'n' } },
          },
          {
            metadata: { kind: 'document' },
            payload: { fields: { text: 'd', attachmentIds: ['att-1', 'att-2'] } },
          },
          {
            metadata: { kind: 'dataset' },
            payload: { fields: { text: 'ds', attachmentId: 'att-3', rows: 5 } },
          },
        ],
      })),
      openVault: vi.fn(async () => ({
        subscribe: () => () => {},
        snapshot: () => ({ configured: true, unlocked: true, pending: false, generation: 1 }),
        list: async () => [{ id: 'v1' }, { id: 'v2' }],
      })),
      restoreBackup: vi.fn(async (_f, _p, _s, approve: (c: number, conflicts: number) => Promise<boolean>) => {
        const ok = await approve(1, 2);
        if (!ok) throw new Error('CONFLICT');
        return { count: 1, tombstones: 0 };
      }),
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(WorkspaceStorage, { workspace, onChanged: async () => {} }));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(host.textContent).toContain('4 KiB used of approximately 256 MiB');
      expect(host.textContent).toContain('Notes1');
      expect(host.textContent).toContain('Documents1');
      expect(host.textContent).toContain('Attachments3');
      expect(host.textContent).toContain('Datasets1');
      expect(host.textContent).toContain('Unlocked (2 items)');

      const fileInput = host.querySelector('input[type="file"]') as HTMLInputElement;
      const mockFile = new File(['abc'], 'archive.vlbak', { type: 'application/octet-stream' });
      Object.defineProperty(fileInput, 'files', { configurable: true, value: [mockFile] });
      await act(async () => {
        fileInput.dispatchEvent(new Event('change', { bubbles: true }));
        await Promise.resolve();
      });

      const passwordInputs = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="password"]'));
      await act(async () => {
        setControlledValue(passwordInputs[0]!, 'pass123');
      });
      await act(async () => {
        host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(host.textContent).toContain('Restore refused: 2 records or deletion markers already exist locally');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('guides empty eligible backup selection, gates export on Step 1 authorization, and reports downloaded .vlbak', async () => {
    const backupCandidates = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'rec-1', revision: 1, kind: 'note', title: 'Permitted Note' }]);
    const exportBackup = vi.fn(async () => {});
    const workspace = {
      syncSubscribe: vi.fn(() => () => {}),
      openVault: vi.fn(async () => ({ subscribe: () => () => {} })),
      beginBackupSession: vi.fn(async () => {}),
      endBackupSession: vi.fn(async () => {}),
      backupCandidates,
      exportBackup,
    } as unknown as LocalWorkspace;

    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(BackupPanel, { workspace, onClose: () => {} }));
        await Promise.resolve();
      });

      const loadBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Load eligible selection'),
      ) as HTMLButtonElement;

      await act(async () => {
        loadBtn.click();
        await Promise.resolve();
      });
      expect(host.textContent).toContain('No export-eligible Normal records found');

      const startBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Start backup session'),
      ) as HTMLButtonElement;
      await act(async () => {
        startBtn.click();
        await Promise.resolve();
      });
      const pauseBtn = Array.from(document.body.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Pause Device Only'),
      ) as HTMLButtonElement;
      await act(async () => {
        pauseBtn.click();
        await Promise.resolve();
      });

      await act(async () => {
        loadBtn.click();
        await Promise.resolve();
      });
      const noteCheckbox = host.querySelector('input[type="checkbox"]') as HTMLInputElement;
      await act(async () => {
        noteCheckbox.click();
      });

      const passInput = host.querySelector('input[name="password"]') as HTMLInputElement;
      await act(async () => {
        setControlledValue(passInput, 'my-strong-passphrase');
      });

      await act(async () => {
        host.querySelector('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
        await Promise.resolve();
      });

      const confirmExport = Array.from(document.body.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Confirm export'),
      ) as HTMLButtonElement;
      await act(async () => {
        confirmExport.click();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(exportBackup).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain('Encrypted .vlbak backup downloaded.');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('returns OfflineSetup to ready with Application up to date after update check finds no waiting worker', async () => {
    const buildId = 'a'.repeat(64);
    const swController = {
      postMessage(msg: { type: string }, transfer: unknown[]) {
        const port = transfer[0] as MessagePort;
        if (msg.type === 'SHELL_STATUS') {
          port.postMessage({ ready: true, buildId, schema: { min: 3, max: 3 } });
        }
      },
    };
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: swController,
        getRegistration: vi.fn(async () => ({
          active: { scriptURL: `${location.origin}/service-worker.js` },
          waiting: null,
          installing: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        })),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });

    const workspace = {
      prepareOffline: vi.fn(async () => {}),
      updateReport: vi.fn(async () => ({
        epoch: 1,
        dbVersion: 3,
        acknowledged: true,
        activeJobs: 0,
        pendingWrites: 0,
      })),
    } as unknown as LocalWorkspace;

    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);

    try {
      await act(async () => {
        root.render(createElement(OfflineSetup, { workspace }));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(host.textContent).toContain('Static shell cached');
      const updateBtn = Array.from(host.querySelectorAll('button')).find(b =>
        b.textContent?.includes('Check and prepare offline update'),
      ) as HTMLButtonElement;

      await act(async () => {
        updateBtn.click();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(host.textContent).toContain('Static shell cached');
      expect(host.textContent).toContain('Application up to date');
      expect(host.textContent).not.toContain('Shell installation pending');
    } finally {
      act(() => root.unmount());
      host.remove();
    }
  });

  it('service worker blocks cross-origin/API requests in Device Only or static setup, and passes through when opted out', async () => {
    await KnowledgeDb.delete('vaultlens-knowledge');
    const db = new KnowledgeDb();
    await db.open();
    await db.settings.bulkPut([
      { key: POLICY_EPOCH, value: 1 },
      { key: DEVICE_ONLY, value: true },
    ]);
    db.close();

    const buildId = 'c'.repeat(64);
    const manifest = readManifest({
      version: 1,
      buildId,
      schema: { min: 3, max: 3 },
      assets: [{ path: SHELL_PATH, sha256: 'd'.repeat(64), bytes: 10 }],
    });

    const listeners: Record<string, (event: unknown) => void> = {};
    const storeMap = new Map<string, Map<string, Response>>();
    const cacheStorage = {
      has: async (name: string) => storeMap.has(name),
      open: async (name: string) => {
        let map = storeMap.get(name);
        if (!map) {
          map = new Map();
          storeMap.set(name, map);
        }
        return {
          match: async (key: string) => map!.get(key),
          put: async (key: string, res: Response) => {
            map!.set(key, res);
          },
          delete: async (key: string) => map!.delete(key),
        };
      },
    };
    const cache = await cacheStorage.open(cacheName(manifest));
    await cache.put(location.origin + READY_PATH, new Response(buildId));
    await cache.put(location.origin + SHELL_PATH, new Response('<html>shell</html>'));

    const networkFetch = vi.fn(async () => new Response('firebase-ok', { status: 200 }));
    vi.stubGlobal('caches', cacheStorage);
    vi.stubGlobal('fetch', networkFetch);
    vi.stubGlobal('__VAULTLENS_OFFLINE_MANIFEST__', manifest);
    vi.stubGlobal(
      'addEventListener',
      (type: string, handler: (event: unknown) => void) => {
        listeners[type] = handler;
      },
    );

    vi.resetModules();
    await import('../../src/sw/service-worker');
    const fetchHandler = listeners['fetch'];
    expect(fetchHandler).toBeTypeOf('function');

    const dispatchFetch = async (url: string, init?: { method?: string; mode?: string }) => {
      let promise!: Promise<Response>;
      fetchHandler!({
        request: {
          url,
          method: init?.method ?? 'GET',
          mode: init?.mode ?? 'cors',
          cache: 'default',
        },
        respondWith: (p: Promise<Response>) => {
          promise = p;
        },
      });
      return promise;
    };

    // 1. Device Only active -> blocks Firebase cross-origin and /__/auth/handler with 403
    const blockedFirebase = await dispatchFetch('https://firestore.googleapis.com/v1/projects/p');
    expect(blockedFirebase.status).toBe(403);
    const blockedAuth = await dispatchFetch(`${location.origin}/__/auth/handler`, { mode: 'navigate' });
    expect(blockedAuth.status).toBe(403);
    expect(networkFetch).not.toHaveBeenCalled();

    // 2. Active static setup lease (even with DEVICE_ONLY=false) -> still blocks non-static requests with 403
    const leaseDb = new KnowledgeDb();
    await leaseDb.open();
    await leaseDb.settings.bulkPut([
      { key: DEVICE_ONLY, value: false },
      { key: STATIC_SETUP_KEY, value: createStaticSetupLease() },
    ]);
    leaseDb.close();

    const blockedDuringSetup = await dispatchFetch('https://firebasevertexai.googleapis.com/v1beta/models');
    expect(blockedDuringSetup.status).toBe(403);
    expect(networkFetch).not.toHaveBeenCalled();

    // 3. Opted out of Device Only with no active setup lease -> passes through Firebase requests, still serves cached shell
    const onlineDb = new KnowledgeDb();
    await onlineDb.open();
    await onlineDb.settings.delete(STATIC_SETUP_KEY);
    onlineDb.close();

    const cachedShell = await dispatchFetch(`${location.origin}/`, { mode: 'navigate' });
    expect(cachedShell.status).toBe(200);
    expect(await cachedShell.text()).toBe('<html>shell</html>');
    expect(networkFetch).not.toHaveBeenCalled();

    const allowedFirebase = await dispatchFetch('https://firebasevertexai.googleapis.com/v1beta/models', {
      method: 'POST',
    });
    expect(allowedFirebase.status).toBe(200);
    expect(await allowedFirebase.text()).toBe('firebase-ok');
    expect(networkFetch).toHaveBeenCalledTimes(1);
  });
});
