import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { assertFails, assertSucceeds, initializeTestEnvironment } from '@firebase/rules-unit-testing';
import type { RulesTestEnvironment } from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDocFromServer,
  getDocsFromServer,
  limit,
  query,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import type { Firestore } from 'firebase/firestore';

const projectId = 'demo-vaultlens-g06-rules';
const uid = 'synthetic-owner';
const other = 'synthetic-other';
const id = () => crypto.randomUUID();
const root = 'users/' + uid;
const keyId = id();
const namespace = id();
const deviceId = id();
const recordId = id();
const settings = { generation: 2, normal: true, vault: false, normalKeyId: keyId, vaultKeyId: null };
const key = { version: 1, namespace, tier: 'NORMAL', writerDeviceId: deviceId };
const device = { generation: 2, active: true, namespace, tier: 'NORMAL', keyId };
const claims = (user: string) => ({
  firebase: { sign_in_provider: 'google.com' as const, identities: { 'google.com': [user] } },
});

let env: RulesTestEnvironment;

function fixture(overrides?: {
  recordId?: string;
  tier?: 'NORMAL' | 'VAULT';
  namespace?: string;
  keyId?: string;
  deviceId?: string;
  generation?: number;
  localRevision?: number;
  baseRevision?: string | null;
  tombstone?: boolean;
  result?: 'applied' | 'conflict';
}) {
  const rid = overrides?.recordId ?? recordId;
  const record = {
    version: 1,
    namespace: overrides?.namespace ?? namespace,
    tier: overrides?.tier ?? 'NORMAL',
    revision: id(),
    recordId: rid,
    operationId: id(),
    deviceId: overrides?.deviceId ?? deviceId,
    generation: overrides?.generation ?? 2,
    keyId: overrides?.keyId ?? keyId,
    localRevision: overrides?.localRevision ?? 1,
    baseRevision: overrides?.baseRevision !== undefined ? overrides.baseRevision : (null as string | null),
    tombstone: overrides?.tombstone ?? false,
    iv: 'AAAAAAAAAAAAAAAA',
    ciphertext: 'AAAAAAAAAAAAAAAAAAAAAA',
    digest: 'a'.repeat(64),
  };
  const receipt = {
    operationId: record.operationId,
    recordId: rid,
    targetRevision: record.revision,
    generation: record.generation,
    digest: record.digest,
    deviceId: record.deviceId,
    namespace: record.namespace,
    tier: record.tier,
    result: overrides?.result ?? 'applied',
  };
  return { record, receipt };
}

function owner(): Firestore {
  return env.authenticatedContext(uid, claims(uid)).firestore() as unknown as Firestore;
}

function write(
  db: Firestore,
  record: ReturnType<typeof fixture>['record'],
  receipt: ReturnType<typeof fixture>['receipt'],
) {
  const batch = writeBatch(db);
  batch.set(doc(db, root + '/records/' + record.recordId), record);
  batch.set(doc(db, root + '/operations/' + receipt.operationId), receipt);
  return batch.commit();
}

beforeAll(async () => {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  if (!host || !/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host) || Number(host.split(':')[1]) > 65535) {
    throw new Error('Loopback emulator required');
  }
  const activeRules = readFileSync('firestore.rules', 'utf8');
  expect(activeRules).toContain('function syncEnabled() { return true; }');
  env = await initializeTestEnvironment({
    projectId,
    firestore: {
      host: '127.0.0.1',
      port: Number(host.split(':')[1]),
      rules: activeRules,
    },
  });
}, 30000);

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, root + '/settings/sync'), settings);
    await setDoc(doc(db, root + '/keys/' + keyId), key);
    await setDoc(doc(db, root + '/devices/' + deviceId), device);
  });
}, 30000);

afterAll(async () => {
  if (env) {
    await env.clearFirestore();
    await env.cleanup();
  }
});

describe('active owner-scoped encrypted sync rules', () => {
  it('supports full owner provisioning lifecycle from initial settings through key binding and device enrollment', async () => {
    const freshUid = 'fresh-google-owner';
    const freshRoot = 'users/' + freshUid;
    const db = env.authenticatedContext(freshUid, claims(freshUid)).firestore() as unknown as Firestore;
    const nKeyId = id();
    const nNs = id();
    const nDevice = id();

    // Cannot create initial settings with normal: true or generation != 1
    await assertFails(
      setDoc(doc(db, freshRoot + '/settings/sync'), {
        generation: 1,
        normal: true,
        vault: false,
        normalKeyId: nKeyId,
        vaultKeyId: null,
      }),
    );

    // 1. Initialize settings/sync (generation 1, both tiers false)
    await assertSucceeds(
      setDoc(doc(db, freshRoot + '/settings/sync'), {
        generation: 1,
        normal: false,
        vault: false,
        normalKeyId: null,
        vaultKeyId: null,
      }),
    );

    // 2. Atomic key provisioning + settings opt-in (generation 2)
    const provisionBatch = writeBatch(db);
    provisionBatch.set(doc(db, freshRoot + '/keys/' + nKeyId), {
      version: 1,
      namespace: nNs,
      tier: 'NORMAL',
      writerDeviceId: nDevice,
    });
    provisionBatch.set(doc(db, freshRoot + '/settings/sync'), {
      generation: 2,
      normal: true,
      vault: false,
      normalKeyId: nKeyId,
      vaultKeyId: null,
    });
    await assertSucceeds(provisionBatch.commit());

    // Cannot replace provisioned normalKeyId with another keyId
    const rogueKey = id();
    const replaceBatch = writeBatch(db);
    replaceBatch.set(doc(db, freshRoot + '/keys/' + rogueKey), {
      version: 1,
      namespace: nNs,
      tier: 'NORMAL',
      writerDeviceId: nDevice,
    });
    replaceBatch.set(doc(db, freshRoot + '/settings/sync'), {
      generation: 3,
      normal: true,
      vault: false,
      normalKeyId: rogueKey,
      vaultKeyId: null,
    });
    await assertFails(replaceBatch.commit());

    // 3. Enroll writer device
    await assertSucceeds(
      setDoc(doc(db, freshRoot + '/devices/' + nDevice), {
        generation: 2,
        active: true,
        namespace: nNs,
        tier: 'NORMAL',
        keyId: nKeyId,
      }),
    );
  }, 30000);

  it('accepts owner CAS create/update, sibling conflicts, fenced cleanup, and bounded tier queries', async () => {
    const db = owner();
    const { record, receipt } = fixture();

    // Initial CAS create with companion receipt
    await assertSucceeds(write(db, record, receipt));
    await assertSucceeds(getDocFromServer(doc(db, root + '/records/' + recordId)));
    await assertSucceeds(getDocFromServer(doc(db, root + '/operations/' + receipt.operationId)));
    await assertSucceeds(
      getDocsFromServer(
        query(
          collection(db, root + '/records'),
          where('tier', '==', 'NORMAL'),
          where('namespace', '==', namespace),
          limit(20),
        ),
      ),
    );

    // Unbounded list or limit > 100 is denied
    await assertFails(getDocsFromServer(collection(db, root + '/records')));
    await assertFails(
      getDocsFromServer(
        query(collection(db, root + '/records'), where('tier', '==', 'NORMAL'), limit(101)),
      ),
    );

    // Receipts are immutable
    await assertFails(
      updateDoc(doc(db, root + '/operations/' + receipt.operationId), { digest: 'b'.repeat(64) }),
    );
    await assertFails(deleteDoc(doc(db, root + '/operations/' + receipt.operationId)));

    // Valid CAS update referencing current head revision
    const updated = fixture({ localRevision: 2, baseRevision: record.revision });
    await assertSucceeds(write(db, updated.record, updated.receipt));

    // Stale baseRevision writes a sibling conflict + conflict receipt
    const conflicting = fixture({
      localRevision: 2,
      baseRevision: record.revision,
      result: 'conflict',
    });
    const conflictBatch = writeBatch(db);
    conflictBatch.set(
      doc(db, root + '/records/' + recordId + '/conflicts/' + conflicting.record.operationId),
      conflicting.record,
    );
    conflictBatch.set(
      doc(db, root + '/operations/' + conflicting.receipt.operationId),
      conflicting.receipt,
    );
    await assertSucceeds(conflictBatch.commit());
    await assertSucceeds(
      getDocFromServer(
        doc(db, root + '/records/' + recordId + '/conflicts/' + conflicting.record.operationId),
      ),
    );
    // Absent conflict read succeeds cleanly for owner
    await assertSucceeds(
      getDocFromServer(doc(db, root + '/records/' + recordId + '/conflicts/' + id())),
    );

    // Fenced remote cleanup: fence settings + create cleanup grant, delete conflict, delete record + mark complete
    const intentId = id();
    const fenceBatch = writeBatch(db);
    fenceBatch.set(doc(db, root + '/settings/sync'), {
      ...settings,
      normal: false,
      generation: 3,
    });
    fenceBatch.set(doc(db, root + '/cleanup/' + recordId), {
      recordId,
      namespace,
      tier: 'NORMAL',
      generation: 3,
      intentId,
      state: 'active',
    });
    await assertSucceeds(fenceBatch.commit());

    await assertSucceeds(
      deleteDoc(
        doc(db, root + '/records/' + recordId + '/conflicts/' + conflicting.record.operationId),
      ),
    );

    const finishCleanup = writeBatch(db);
    finishCleanup.delete(doc(db, root + '/records/' + recordId));
    finishCleanup.update(doc(db, root + '/cleanup/' + recordId), { state: 'complete' });
    await assertSucceeds(finishCleanup.commit());
  }, 30000);

  it('rejects unauthenticated, anonymous, password-only, and cross-owner access even with real documents', async () => {
    const { record, receipt } = fixture();
    await assertSucceeds(write(owner(), record, receipt));

    const unauthorizedContexts = [
      env.unauthenticatedContext(),
      env.authenticatedContext(uid, {
        firebase: { sign_in_provider: 'anonymous' as const, identities: {} },
      }),
      env.authenticatedContext(uid, {
        firebase: { sign_in_provider: 'password' as const, identities: { email: ['a@b.com'] } },
      }),
      env.authenticatedContext(other, claims(other)),
    ];

    for (const c of unauthorizedContexts) {
      const db = c.firestore() as unknown as Firestore;
      await assertFails(getDocFromServer(doc(db, root + '/settings/sync')));
      await assertFails(getDocFromServer(doc(db, root + '/keys/' + keyId)));
      await assertFails(getDocFromServer(doc(db, root + '/devices/' + deviceId)));
      await assertFails(getDocFromServer(doc(db, root + '/records/' + recordId)));
      await assertFails(getDocFromServer(doc(db, root + '/operations/' + receipt.operationId)));
      await assertFails(write(db, record, receipt));
    }
  }, 30000);

  it('denies direct writes, extra fields, ungranted Vault tier, stale generation, wrong receipts, chunks, and ungranted cleanup', async () => {
    const db = owner();
    const { record, receipt } = fixture();

    // Missing companion receipt or missing record
    await assertFails(setDoc(doc(db, root + '/records/' + recordId), record));
    await assertFails(setDoc(doc(db, root + '/operations/' + receipt.operationId), receipt));

    // Schema pollution / plaintext leakage
    await assertFails(
      write(db, { ...record, title: 'synthetic plaintext' } as typeof record, receipt),
    );

    // Stale generation, mismatched digest, oversized ciphertext, malformed IV
    await assertFails(write(db, { ...record, generation: 1 }, { ...receipt, generation: 1 }));
    await assertFails(write(db, record, { ...receipt, digest: 'b'.repeat(64) }));
    await assertFails(write(db, { ...record, ciphertext: 'x'.repeat(131073) }, receipt));
    await assertFails(write(db, { ...record, iv: 'short' }, receipt));

    // Ungranted VAULT tier cannot be written using NORMAL key/settings
    const vaultAttempt = fixture({ tier: 'VAULT', recordId: id() });
    await assertFails(write(db, vaultAttempt.record, vaultAttempt.receipt));

    // Commit valid record, then verify chunks, direct delete, duplicate create, and post-revocation access fail
    await assertSucceeds(write(db, record, receipt));
    await assertFails(
      setDoc(doc(db, root + '/records/' + recordId + '/chunks/' + id()), {
        ciphertext: record.ciphertext,
      }),
    );
    await assertFails(deleteDoc(doc(db, root + '/records/' + recordId)));

    const next = fixture({ localRevision: 2, baseRevision: null });
    await assertFails(write(db, next.record, next.receipt));

    // Tombstone cannot be resurrected back to active record
    const tomb = fixture({ localRevision: 2, baseRevision: record.revision, tombstone: true });
    await assertSucceeds(write(db, tomb.record, tomb.receipt));
    const resurrect = fixture({
      localRevision: 3,
      baseRevision: tomb.record.revision,
      tombstone: false,
    });
    await assertFails(write(db, resurrect.record, resurrect.receipt));

    // Revoking tier immediately blocks reads and writes
    await assertSucceeds(
      updateDoc(doc(db, root + '/settings/sync'), { generation: 3, normal: false }),
    );
    await assertFails(getDocFromServer(doc(db, root + '/records/' + recordId)));
    await assertFails(
      write(
        db,
        { ...resurrect.record, tombstone: true, generation: 3 },
        { ...resurrect.receipt, generation: 3 },
      ),
    );
  }, 30000);
});
