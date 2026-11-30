// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { getApps } from 'firebase/app';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOperation, type OperationContext } from '@web/core/contracts/runtime';
import { authenticatedData, type EnvelopeIdentity } from '@web/core/crypto/aad';
import { VaultCipher } from '@web/core/crypto/envelope';
import { unlockReadOnlyKey } from '@web/core/crypto/key-envelope';
import { VaultKeys } from '@web/core/crypto/keys';
import {
  VaultRepository,
  openPackage,
  sealPackage,
  vaultRecord,
} from '@web/core/crypto/vault-repository';
import { VaultSession } from '@web/core/crypto/vault-session';
import type { PolicyScope } from '@web/core/policy/classification';
import { DEVICE_ONLY, openKnowledgeDb } from '@web/core/storage/db';
import { createBackup } from '@web/core/storage/backup';
import type { BackupAuthority } from '@web/core/storage/backup-snapshot';
import { inspectBackup, verifyBackup } from '@web/core/storage/restore';
import { restoreVaultBackup } from '@web/core/storage/restore-vault';
import { normalRecord } from '@web/core/storage/schema';
import { readEpoch } from '@web/core/storage/transactions';
import { snapshotVaultBackup } from '@web/core/storage/vault-backup';
import {
  exactPreparedSync,
  openSyncOperation,
  prepareNormalSync,
  prepareVaultSync,
} from '@web/core/sync/sync-crypto';
import {
  brokerEnvelope,
  canonicalOperation,
  operationDigest,
  parseBrokerEnvelope,
  parseOperation,
  type SyncHeader,
} from '@web/core/sync/sync-envelope';
import {
  initBackgroundServiceWorker,
  type BackgroundChromeApi,
} from '../../src/background/service-worker';
import { clearAllStagedClips } from '../../src/host/clip-queue';
import { signInWithChromeIdentity } from '../../src/host/extension-auth';
import { createExtensionWorkspaceRelease } from '../../src/host/extension-release';
import { createExtensionFirebaseHost } from '../../src/host/firebase-host';
import { resolveExtensionSurfaceOrigin } from '../../src/host/worker-urls';

const EXT_ID = 'abcdefghijklmnopabcdefghijklmnop';
const EXT_ORIGIN = `chrome-extension://${EXT_ID}`;

const VALID_ENV: Readonly<Record<string, unknown>> = {
  VITE_FIREBASE_API_KEY: 'AIza' + 'C'.repeat(35),
  VITE_FIREBASE_APP_ID: '1:123456789012:web:0000000000000000000000',
  VITE_FIREBASE_PROJECT_ID: 'demo-vaultlens',
  VITE_FIREBASE_AUTH_DOMAIN: 'demo-vaultlens.firebaseapp.com',
  VITE_FIREBASE_ENV: 'prod',
  VITE_FIREBASE_PROD_PROJECT: 'demo-vaultlens',
  VITE_FIREBASE_RECAPTCHA_SITE_KEY: '6LeTestSiteKeyShouldBeIgnoredInMV3',
};

// Canonical cross-platform (Web + Android SyncWireParityTest) test vectors
const GOLDEN_KEY_ENVELOPE_JSON =
  '{"version":1,"namespace":"11111111-1111-4111-8111-111111111111","keyId":"22222222-2222-4222-8222-222222222222","kdf":{"version":1,"iterations":600000,"salt":"az9Eo41z_kGfu548ufIL_w"},"wrapped":{"iv":"q03cMCNpokfh5Sab","ciphertext":"-pHPOy4XF9FSqIhO7FbTnKRX4y2qts_DKIfef0Dor7bnW8HAsEXqrOWbf8MVNr0f"},"canary":{"iv":"QarkM2ugE6wbw-Yv","ciphertext":"rYuxfkAnlITm8ZpHNL9179m2u8u2usgPhxDlMTRRcSNWuwj-OGSQ"}}';

const GOLDEN_SYNC_WIRE =
  '{"version":1,"operationId":"33333333-3333-4333-8333-333333333333","uid":"aliceGoogleUid01","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","deviceId":"44444444-4444-4444-8444-444444444444","generation":1,"policyEpoch":5,"recordId":"55555555-5555-4555-8555-555555555555","localRevision":1,"baseRevision":null,"targetRevision":"66666666-6666-4666-8666-666666666666","tombstone":false,"sealed":{"identity":{"version":1,"purpose":"sync","namespace":"11111111-1111-4111-8111-111111111111","tier":"NORMAL","id":"55555555-5555-4555-8555-555555555555","revision":1,"schemaVersion":1,"keyId":"22222222-2222-4222-8222-222222222222","manifestId":null,"chunkIndex":null,"chunkCount":null},"iv":"z3vEGuJsIqeY-vG8","ciphertext":"K1nGjnS6ivgAIcUgYQ3uKfEcMfwzaaR47xNQPspxMqh9_y-i1zn7bcjszVnHWUELLgGY_ekmEG87CBv9SKEbrwdU5TE6Q0OJPPrjrAMXEVbwK1bCThfpyXCKVx3Blh66YakvLTewaWVQJvBs"}}';

const GOLDEN_SYNC_DIGEST =
  '331069009f08b9b8a27df033a384f3aefbaa911730e4e0702ce29152299acb79';

const originalBlobArrayBuffer = Object.getOwnPropertyDescriptor(
  Blob.prototype,
  'arrayBuffer',
);

function installSecureContextAndWebLocks(): void {
  Object.defineProperty(globalThis, 'isSecureContext', {
    configurable: true,
    value: true,
  });

  if (typeof Blob.prototype.arrayBuffer !== 'function') {
    Object.defineProperty(Blob.prototype, 'arrayBuffer', {
      configurable: true,
      value: function arrayBuffer(this: Blob): Promise<ArrayBuffer> {
        return new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.onerror = () => reject(reader.error ?? new Error('BLOB_READ_FAILED'));
          reader.readAsArrayBuffer(this);
        });
      },
    });
  }

  const queues = new Map<string, Promise<unknown>>();
  const locks = {
    request: (
      name: string,
      second: unknown,
      third?: (lock: unknown) => Promise<unknown>,
    ) => {
      const callback =
        typeof second === 'function'
          ? (second as (lock: unknown) => Promise<unknown>)
          : third;
      if (typeof callback !== 'function') {
        return Promise.resolve(undefined);
      }
      const prev = queues.get(name) ?? Promise.resolve();
      const run = prev.then(() => callback({}));
      queues.set(
        name,
        run.then(
          () => undefined,
          () => undefined,
        ),
      );
      return run;
    },
  };

  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: locks,
  });
}

function createColdBootBackgroundChromeApi(): BackgroundChromeApi {
  const sessionStore = new Map<string, unknown>();
  const localStore = new Map<string, unknown>();
  return {
    runtime: {
      getURL: (path: string) => `${EXT_ORIGIN}/${path.replace(/^\/+/, '')}`,
      sendMessage: vi.fn(async () => undefined),
      onInstalled: { addListener: vi.fn() },
      onMessage: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    contextMenus: {
      removeAll: vi.fn(async () => undefined),
      create: vi.fn(),
      onClicked: { addListener: vi.fn() },
    },
    commands: {
      onCommand: { addListener: vi.fn() },
    },
    sidePanel: {
      setPanelBehavior: vi.fn(async () => undefined),
      open: vi.fn(async () => undefined),
    },
    scripting: {
      executeScript: vi.fn(async () => []),
    },
    tabs: {
      query: vi.fn(async () => []),
      sendMessage: vi.fn(async () => undefined),
      create: vi.fn(async () => undefined),
    },
    idle: {
      setDetectionInterval: vi.fn(),
      onStateChanged: { addListener: vi.fn() },
    },
    alarms: {
      create: vi.fn(),
      clear: vi.fn(async () => true),
      onAlarm: { addListener: vi.fn() },
    },
    storage: {
      session: {
        async get(keys) {
          if (typeof keys === 'string') {
            return sessionStore.has(keys)
              ? { [keys]: structuredClone(sessionStore.get(keys)) }
              : {};
          }
          return Object.fromEntries(sessionStore.entries());
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            sessionStore.set(k, structuredClone(v));
          }
        },
        async remove(keys) {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const k of list) sessionStore.delete(k);
        },
      },
      local: {
        async get(keys) {
          if (typeof keys === 'string') {
            return localStore.has(keys)
              ? { [keys]: structuredClone(localStore.get(keys)) }
              : {};
          }
          return Object.fromEntries(localStore.entries());
        },
        async set(items) {
          for (const [k, v] of Object.entries(items)) {
            localStore.set(k, structuredClone(v));
          }
        },
      },
    },
  };
}

function createPermissiveBackupAuthority(vaultUnlocked: boolean): BackupAuthority {
  const scope: PolicyScope = {
    strict: 'ONLINE_ALLOWED',
    vaultUnlocked,
    chatLocalOnly: true,
    humanConfirmed: true,
    publicReviewed: false,
    capabilityVerified: true,
    ciphertextVerified: true,
    ciphertextOptIn: true,
  };
  return {
    current: (ctx: OperationContext) =>
      !ctx.signal.aborted && performance.now() < ctx.deadline,
    scope: () => scope,
  };
}

describe('EXT05.02 — Zero-Egress Cold Boot (ET02) & 3-Way Encrypted Sync / .vlbak Parity (ET08)', () => {
  beforeEach(async () => {
    installSecureContextAndWebLocks();
    await clearAllStagedClips();
    await Dexie.delete('vaultlens-knowledge');
  });

  afterEach(async () => {
    if (originalBlobArrayBuffer) {
      Object.defineProperty(Blob.prototype, 'arrayBuffer', originalBlobArrayBuffer);
    } else {
      Reflect.deleteProperty(Blob.prototype, 'arrayBuffer');
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await clearAllStagedClips();
    await Dexie.delete('vaultlens-knowledge');
  });

  it('ET02: emits 0 fetch / WebSocket / ServiceWorker requests across initBackgroundServiceWorker, createExtensionFirebaseHost, createExtensionWorkspaceRelease, and gated auth', async () => {
    const fetchSpy = vi.fn(() => {
      throw new Error('Unexpected cold-boot fetch egress');
    });
    const wsSpy = vi.fn(() => {
      throw new Error('Unexpected cold-boot WebSocket egress');
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('WebSocket', wsSpy);

    const swRegisterSpy = vi.fn();
    Object.defineProperty(globalThis.navigator, 'serviceWorker', {
      configurable: true,
      value: { register: swRegisterSpy },
    });

    const chromeBg = createColdBootBackgroundChromeApi();
    const bgController = initBackgroundServiceWorker(chromeBg, {
      createBroadcastChannel: () => null,
      webStorage: null,
    });

    const firebaseHost = createExtensionFirebaseHost({
      env: VALID_ENV,
      runtimeOrigin: EXT_ORIGIN,
    });

    const runtimeUrlHost = {
      id: EXT_ID,
      getURL: (path: string) => `${EXT_ORIGIN}/${path.replace(/^\/+/, '')}`,
    };
    const releaseBundle = createExtensionWorkspaceRelease(VALID_ENV, runtimeUrlHost);

    try {
      expect(bgController.getSnapshot().deviceOnly).toBe(true);
      expect(bgController.getSnapshot().vaultLocked).toBe(true);

      expect(firebaseHost.isDeviceOnly()).toBe(true);
      expect(firebaseHost.getActiveApp()).toBeNull();
      expect(getApps()).toHaveLength(0);
      await expect(firebaseHost.acquireOnlineApp()).rejects.toThrow('POLICY_DENIED');

      expect(resolveExtensionSurfaceOrigin(runtimeUrlHost)).toBe(EXT_ORIGIN);
      expect(releaseBundle.surfaceOrigin).toBe(EXT_ORIGIN);
      expect(releaseBundle.release.target.project.siteKey).toBe('');
      expect(releaseBundle.release.current()).toBe(false);
      expect(releaseBundle.release.target.current()).toBe(false);
      expect(releaseBundle.release.transportCurrent()).toBe(false);
      expect(releaseBundle.release.teardownCurrent()).toBe(false);
      expect(releaseBundle.release.authDestination).toBe('');
      expect(releaseBundle.release.firestoreDestination).toBe('');
      expect(releaseBundle.transitionVerified()).toBe(true);
      expect(releaseBundle.recoveryVerified()).toBe(true);

      const getAuthToken = vi.fn(async () => ({ token: 'should-never-be-requested' }));
      const launchWebAuthFlow = vi.fn(async () => undefined);
      await expect(
        signInWithChromeIdentity({
          app: null as never,
          isDeviceOnly: () => firebaseHost.isDeviceOnly(),
          identity: {
            getAuthToken,
            launchWebAuthFlow,
            getRedirectURL: () => `https://${EXT_ID}.chromiumapp.org/`,
            removeCachedAuthToken: vi.fn(async () => undefined),
          },
        }),
      ).rejects.toThrow('POLICY_DENIED');
      expect(getAuthToken).not.toHaveBeenCalled();
      expect(launchWebAuthFlow).not.toHaveBeenCalled();

      expect(fetchSpy).not.toHaveBeenCalled();
      expect(wsSpy).not.toHaveBeenCalled();
      expect(swRegisterSpy).not.toHaveBeenCalled();
    } finally {
      bgController.dispose();
    }
  });

  it('ET08: verifies byte-for-byte Web & Android golden SyncOperation wire parity and rejects tampered AAD/ciphertexts', async () => {
    const parsed = parseOperation(GOLDEN_SYNC_WIRE);
    expect(canonicalOperation(parsed)).toBe(GOLDEN_SYNC_WIRE);
    expect(await operationDigest(GOLDEN_SYNC_WIRE)).toBe(GOLDEN_SYNC_DIGEST);

    // policyEpoch is intentionally excluded from remote operationDigest identity
    const epochShiftedWire = canonicalOperation({ ...parsed, policyEpoch: 99 });
    expect(await operationDigest(epochShiftedWire)).toBe(GOLDEN_SYNC_DIGEST);

    const broker = brokerEnvelope(GOLDEN_SYNC_WIRE);
    expect(parseBrokerEnvelope(broker)).toEqual(parsed);

    const envelope = JSON.parse(GOLDEN_KEY_ENVELOPE_JSON) as {
      namespace: string;
      keyId: string;
    };
    const readOnlyDek = await unlockReadOnlyKey(
      'vault-passphrase-!@#',
      envelope,
      envelope.namespace,
      envelope.keyId,
    );

    const expectedHeader: SyncHeader = {
      version: parsed.version,
      operationId: parsed.operationId,
      uid: parsed.uid,
      namespace: parsed.namespace,
      tier: parsed.tier,
      deviceId: parsed.deviceId,
      generation: parsed.generation,
      policyEpoch: parsed.policyEpoch,
      recordId: parsed.recordId,
      localRevision: parsed.localRevision,
      baseRevision: parsed.baseRevision,
      targetRevision: parsed.targetRevision,
      tombstone: parsed.tombstone,
    };

    const plaintextBytes = await openSyncOperation(
      readOnlyDek,
      expectedHeader,
      envelope.keyId,
      parsed,
      new AbortController().signal,
    );
    expect(new TextDecoder().decode(plaintextBytes)).toBe(
      '{"metadata":{"id":"55555555-5555-4555-8555-555555555555"},"payload":{"title":"Synced Note"}}',
    );

    // Tampered header AAD fields must fail closed with POLICY_DENIED
    await expect(
      openSyncOperation(
        readOnlyDek,
        { ...expectedHeader, uid: 'malloryUid99' },
        envelope.keyId,
        parsed,
        new AbortController().signal,
      ),
    ).rejects.toThrow('POLICY_DENIED');

    await expect(
      openSyncOperation(
        readOnlyDek,
        { ...expectedHeader, tombstone: true },
        envelope.keyId,
        parsed,
        new AbortController().signal,
      ),
    ).rejects.toThrow('POLICY_DENIED');

    // Tampered ciphertext must fail AES-GCM authentication tag verification
    const tamperedWireObj = JSON.parse(GOLDEN_SYNC_WIRE) as {
      sealed: { ciphertext: string };
    };
    const origCt = tamperedWireObj.sealed.ciphertext;
    const flippedChar = origCt[0] === 'K' ? 'L' : 'K';
    tamperedWireObj.sealed.ciphertext = flippedChar + origCt.slice(1);
    await expect(
      openSyncOperation(
        readOnlyDek,
        expectedHeader,
        envelope.keyId,
        tamperedWireObj,
        new AbortController().signal,
      ),
    ).rejects.toThrow();

    // Tampered broker base64 padding / non-canonical JSON must fail closed
    expect(() => parseBrokerEnvelope(`${broker}=`)).toThrow('INVALID_INPUT');
    expect(() =>
      parseOperation(GOLDEN_SYNC_WIRE.replace('"version":1', ' "version": 1')),
    ).toThrow('INVALID_INPUT');
  }, 20_000);

  it('ET08: seals and opens NORMAL & VAULT sync operations and VaultPackages under chrome-extension:// host context while rejecting AAD/ciphertext tampering', async () => {
    const db = await openKnowledgeDb(() => {});
    try {
      const profileId = crypto.randomUUID();
      const namespace = crypto.randomUUID();
      const recordId = crypto.randomUUID();
      const vaultRecordId = crypto.randomUUID();
      const epoch = await readEpoch(db);

      const keys = new VaultKeys(db);
      const signal = new AbortController().signal;
      await keys.setup(profileId, namespace, 'Ext-Parity-Vault-Pass!42', epoch, signal);
      const { row, key } = await keys.authenticate(
        profileId,
        namespace,
        'Ext-Parity-Vault-Pass!42',
      );

      // 1. NORMAL sync envelope sealed & opened cleanly
      const normalHeader: SyncHeader = {
        version: 1,
        operationId: crypto.randomUUID(),
        uid: 'extGoogleUser01',
        namespace,
        tier: 'NORMAL',
        deviceId: crypto.randomUUID(),
        generation: 1,
        policyEpoch: epoch + 1,
        recordId,
        localRevision: 1,
        baseRevision: null,
        targetRevision: crypto.randomUUID(),
        tombstone: false,
      };
      const normalCandidate = normalRecord.parse({
        metadata: {
          schemaVersion: 1,
          id: recordId,
          profileId,
          revision: 1,
          kind: 'note',
          policy: {
            storage: 'NORMAL',
            egress: 'CIPHERTEXT_ONLY',
            sync: 'CIPHERTEXT_OPT_IN',
            version: 1,
          },
          createdAt: '2026-11-30T07:00:00.000Z',
          updatedAt: '2026-11-30T07:00:00.000Z',
          state: 'active',
          origin: 'captured',
          lineage: [],
        },
        payload: {
          title: 'Extension Clipped Note',
          tags: ['ext', 'parity'],
          capturedAt: '2026-11-30T07:00:00.000Z',
          mime: null,
          hash: null,
          fields: { text: `Captured under ${EXT_ORIGIN}` },
        },
      });

      const preparedNormal = await prepareNormalSync(
        keys,
        {
          profileId,
          keyId: row.keyId,
          namespace,
          policyEpoch: epoch,
          signal,
          key,
          current: () => true,
        },
        normalHeader,
        normalCandidate,
      );
      const verifiedOp = exactPreparedSync(
        preparedNormal,
        profileId,
        normalCandidate,
        epoch + 1,
      );
      expect(verifiedOp.tier).toBe('NORMAL');

      const openedNormal = await openSyncOperation(
        key,
        normalHeader,
        row.keyId,
        parseBrokerEnvelope(brokerEnvelope(preparedNormal.wire)),
        signal,
      );
      expect(JSON.parse(new TextDecoder().decode(openedNormal))).toEqual(normalCandidate);

      // 2. VAULT sync envelope & VaultPackage round-trip + tamper rejection
      const vaultHeader: SyncHeader = {
        ...normalHeader,
        operationId: crypto.randomUUID(),
        tier: 'VAULT',
        recordId: vaultRecordId,
        targetRevision: crypto.randomUUID(),
      };
      const vaultCandidate = vaultRecord.parse({
        metadata: {
          schemaVersion: 1,
          id: vaultRecordId,
          profileId,
          revision: 1,
          kind: 'note',
          policy: {
            storage: 'VAULT',
            egress: 'CIPHERTEXT_ONLY',
            sync: 'CIPHERTEXT_OPT_IN',
            version: 1,
          },
          createdAt: '2026-11-30T07:05:00.000Z',
          updatedAt: '2026-11-30T07:05:00.000Z',
          state: 'active',
          origin: 'captured',
          lineage: [],
        },
        payload: {
          title: 'Extension Protected Note',
          tags: ['vault'],
          capturedAt: '2026-11-30T07:05:00.000Z',
          mime: null,
          hash: null,
          fields: { text: 'Confidential parity payload' },
        },
      });

      const preparedVault = await prepareVaultSync(
        keys,
        {
          profileId,
          keyId: row.keyId,
          namespace,
          policyEpoch: epoch,
          signal,
          key,
          current: () => true,
        },
        vaultHeader,
        vaultCandidate,
      );
      const openedVaultSync = await openSyncOperation(
        key,
        vaultHeader,
        row.keyId,
        parseOperation(preparedVault.wire),
        signal,
      );
      expect(JSON.parse(new TextDecoder().decode(openedVaultSync))).toEqual(
        vaultCandidate,
      );

      // Seal and open VaultPackage with authentic AAD, then verify AAD mismatch fails closed
      const cipher = new VaultCipher(keys);
      const access = {
        profileId,
        namespace,
        keyId: row.keyId,
        generation: 1,
        policyEpoch: epoch,
        signal,
        key,
      };
      const pkgBytes = await sealPackage(cipher, access, {
        value: vaultCandidate,
        history: [],
      });
      const reopenedPkg = await openPackage(access, vaultRecordId, 1, pkgBytes);
      expect(reopenedPkg.value).toEqual(vaultCandidate);

      // Mismatched recordId or revision or tampered envelope AAD must fail closed
      await expect(openPackage(access, crypto.randomUUID(), 1, pkgBytes)).rejects.toThrow(
        'POLICY_DENIED',
      );
      await expect(openPackage(access, vaultRecordId, 2, pkgBytes)).rejects.toThrow(
        'POLICY_DENIED',
      );

      const tamperedPkg = JSON.parse(new TextDecoder().decode(pkgBytes)) as {
        identity: EnvelopeIdentity;
        iv: string;
        ciphertext: string;
      };
      const aadBefore = authenticatedData(tamperedPkg.identity);
      expect(aadBefore.byteLength).toBeGreaterThan(0);
      tamperedPkg.identity.namespace = crypto.randomUUID();
      await expect(
        openPackage(
          access,
          vaultRecordId,
          1,
          new TextEncoder().encode(JSON.stringify(tamperedPkg)),
        ),
      ).rejects.toThrow('POLICY_DENIED');
    } finally {
      db.close();
    }
  }, 20_000);

  it('ET08: creates, verifies, exports, and restores .vlbak encrypted backups across independent namespaces while rejecting tampered archives and wrong passphrases', async () => {
    const sourceDb = await openKnowledgeDb(() => {});
    try {
      // 1. Standalone NORMAL .vlbak archive verification + tamper guards
      const standaloneNs = crypto.randomUUID();
      const standaloneBytes = new TextEncoder().encode(
        JSON.stringify({ origin: EXT_ORIGIN, title: 'Standalone Normal Backup' }),
      );
      const normalBlob = await createBackup({
        namespace: standaloneNs,
        tier: 'NORMAL',
        password: 'Backup-Password-Normal-1!',
        entries: [
          {
            id: crypto.randomUUID(),
            revision: 1,
            kind: 'record',
            bytes: standaloneBytes,
            policy: {
              storage: 'NORMAL',
              egress: 'CIPHERTEXT_ONLY',
              sync: 'NEVER',
              version: 1,
            },
            secret: false,
          },
        ],
        vaultRecovery: null,
        scope: createPermissiveBackupAuthority(false).scope({} as OperationContext),
        current: () => true,
        allowSecretBackup: false,
      });

      expect(await inspectBackup(normalBlob)).toEqual({
        namespace: standaloneNs,
        tier: 'NORMAL',
      });
      const verifiedNormal = await verifyBackup(
        normalBlob,
        'Backup-Password-Normal-1!',
        standaloneNs,
        'NORMAL',
        () => true,
      );
      expect(Array.from(verifiedNormal.entries[0]?.bytes ?? [])).toEqual(
        Array.from(standaloneBytes),
      );
      expect(new TextDecoder().decode(verifiedNormal.entries[0]?.bytes)).toBe(
        new TextDecoder().decode(standaloneBytes),
      );
      await expect(
        verifyBackup(normalBlob, 'Wrong-Password!', standaloneNs, 'NORMAL', () => true),
      ).rejects.toThrow('POLICY_DENIED');

      // 2. Full VAULT .vlbak snapshotVaultBackup -> restoreVaultBackup cross-namespace parity
      // Explicit opt-out of Device Only is required before encrypted .vlbak export
      await sourceDb.settings.put({ key: DEVICE_ONLY, value: false });

      const sourceProfileId = crypto.randomUUID();
      const sourceNamespace = crypto.randomUUID();
      const sourceVaultPassword = 'Source-Vault-Passphrase-!1';
      const backupPassword = 'Portable-Vlbak-Password-!2';
      const secretNoteId = crypto.randomUUID();

      const sourceSession = new VaultSession(
        sourceDb,
        sourceProfileId,
        sourceNamespace,
        () => {},
      );
      await sourceSession.unlock(sourceVaultPassword, true);

      const sourceRepo = new VaultRepository(sourceDb, sourceSession, () => true);
      const sourceEpoch = await readEpoch(sourceDb);
      const captureCtx = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: sourceProfileId,
          policyEpoch: sourceEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'capture',
        },
        60_000,
        new AbortController().signal,
      );

      await sourceRepo.create(
        captureCtx,
        {
          metadata: {
            schemaVersion: 1,
            id: secretNoteId,
            profileId: sourceProfileId,
            revision: 1,
            kind: 'note',
            policy: {
              storage: 'VAULT',
              egress: 'NEVER',
              sync: 'NEVER',
              version: 1,
            },
            createdAt: '2026-11-30T07:10:00.000Z',
            updatedAt: '2026-11-30T07:10:00.000Z',
            state: 'active',
            origin: 'captured',
            lineage: [],
          },
          payload: {
            title: 'Cross-Platform Vault Backup Note',
            tags: ['vlbak', 'parity'],
            capturedAt: '2026-11-30T07:10:00.000Z',
            mime: null,
            hash: null,
            fields: { text: 'Restorable across Web, Extension, and Android' },
          },
        },
        true,
      );

      const permCtx = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: sourceProfileId,
          policyEpoch: sourceEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'mutate',
        },
        60_000,
        new AbortController().signal,
      );
      await sourceRepo.setBackupPermission(permCtx, secretNoteId, 1, true, true);

      const exportEpoch = await readEpoch(sourceDb);
      const exportCtx = createOperation(
        {
          operationId: crypto.randomUUID(),
          profileId: sourceProfileId,
          policyEpoch: exportEpoch,
          configVersion: 1,
          capabilityVersion: 1,
          purpose: 'export',
        },
        60_000,
        new AbortController().signal,
      );
      const authority = createPermissiveBackupAuthority(true);
      const vlbakBlob = await snapshotVaultBackup(
        sourceDb,
        exportCtx,
        sourceSession,
        [secretNoteId],
        backupPassword,
        authority,
        false,
        false,
      );

      expect(await inspectBackup(vlbakBlob)).toEqual({
        namespace: sourceNamespace,
        tier: 'VAULT',
      });

      // Tampering a single ciphertext byte in the .vlbak archive must reject verification
      const rawArchive = new Uint8Array(await vlbakBlob.arrayBuffer());
      rawArchive[rawArchive.length - 1] = (rawArchive[rawArchive.length - 1] ?? 0) ^ 0xff;
      await expect(
        verifyBackup(
          new Blob([rawArchive]),
          backupPassword,
          sourceNamespace,
          'VAULT',
          () => true,
        ),
      ).rejects.toThrow('POLICY_DENIED');

      // Restore the valid .vlbak archive into a fresh target Vault profile/namespace
      sourceSession.dispose();
      sourceDb.close();
      await Dexie.delete('vaultlens-knowledge');

      const targetDb = await openKnowledgeDb(() => {});
      try {
        const targetProfileId = crypto.randomUUID();
        const targetNamespace = crypto.randomUUID();
        const targetVaultPassword = 'Target-Vault-Passphrase-!3';

        const targetSession = new VaultSession(
          targetDb,
          targetProfileId,
          targetNamespace,
          () => {},
        );
        await targetSession.unlock(targetVaultPassword, true);

        const targetEpoch = await readEpoch(targetDb);
        const restoreCtx = createOperation(
          {
            operationId: crypto.randomUUID(),
            profileId: targetProfileId,
            policyEpoch: targetEpoch,
            configVersion: 1,
            capabilityVersion: 1,
            purpose: 'mutate',
          },
          60_000,
          new AbortController().signal,
        );

        // Wrong source Vault password must reject restoration cleanly
        await expect(
          restoreVaultBackup(
            targetDb,
            restoreCtx,
            targetSession,
            vlbakBlob,
            backupPassword,
            sourceNamespace,
            'Wrong-Source-Password!',
            {
              current: ctx => !ctx.signal.aborted && performance.now() < ctx.deadline,
              approve: async () => true,
            },
          ),
        ).rejects.toThrow('POLICY_DENIED');

        const restored = await restoreVaultBackup(
          targetDb,
          restoreCtx,
          targetSession,
          vlbakBlob,
          backupPassword,
          sourceNamespace,
          sourceVaultPassword,
          {
            current: ctx => !ctx.signal.aborted && performance.now() < ctx.deadline,
            approve: async () => true,
          },
        );
        expect(restored).toEqual({ count: 1, tombstones: 0 });

        // Re-authenticate target session after epoch bump & verify restored Vault record
        targetSession.dispose();
        const reopenedSession = new VaultSession(
          targetDb,
          targetProfileId,
          targetNamespace,
          () => {},
        );
        await reopenedSession.unlock(targetVaultPassword, false);
        const reopenedRepo = new VaultRepository(targetDb, reopenedSession, () => true);
        const postRestoreEpoch = await readEpoch(targetDb);
        const retrieveCtx = createOperation(
          {
            operationId: crypto.randomUUID(),
            profileId: targetProfileId,
            policyEpoch: postRestoreEpoch,
            configVersion: 1,
            capabilityVersion: 1,
            purpose: 'retrieve',
          },
          60_000,
          new AbortController().signal,
        );
        const restoredRecord = await reopenedRepo.read(
          retrieveCtx,
          secretNoteId,
          'manual',
          true,
        );
        expect(restoredRecord.payload.title).toBe('Cross-Platform Vault Backup Note');
        expect(restoredRecord.payload.tags).toEqual(['vlbak', 'parity']);
        expect(restoredRecord.payload.fields.text).toBe(
          'Restorable across Web, Extension, and Android',
        );
        expect(restoredRecord.metadata.profileId).toBe(targetProfileId);
        // Rebound restored record retains conservative NEVER egress/sync policy
        expect(restoredRecord.metadata.policy.egress).toBe('NEVER');
        expect(restoredRecord.metadata.policy.sync).toBe('NEVER');

        reopenedSession.dispose();
      } finally {
        targetDb.close();
      }
    } finally {
      if (sourceDb.isOpen()) {
        sourceDb.close();
      }
    }
  }, 20_000);
});
