import { captureValue } from '../../src/core/knowledge/capture';
import { NormalBlobStore } from '../../src/core/storage/blob-store';
import { probeOpfs, readBlob, writeBlob } from '../../src/core/storage/blob-backend';
import { recoverNormalBlob } from '../../src/core/storage/recovery';
import { check, openRecoveryHost, operation, localRepository, profile, current, canary } from './recovery-host';

export async function stageInterruptedBlob() {
  const db = await openRecoveryHost();
  try {
    check(await probeOpfs() && await db.blobManifest.count() === 0 && await db.normalRecords.count() === 0 &&
      await db.vaultEnvelopes.count() === 0 && await db.keyEnvelopes.count() === 0, 'Fresh OPFS-capable browser required');
    const repo = localRepository(db);
    const record = captureValue(profile, { kind: 'document', title: canary, tags: [], fields: { text: '', attachmentIds: [] } });
    const saved = await repo.save(await operation(db, 'capture'), record, null);
    const store = new NormalBlobStore(db, { current, allows: () => true }, 'opfs', 32 * 1024 * 1024);
    const bytes = new TextEncoder().encode(canary);
    const fail = (changes: Partial<{ state: string }>) => {
      if (changes.state === 'COMMITTED') throw new Error('synthetic blob commit fault');
    };
    db.mutationJournal.hook('updating', fail);
    let failed = false;
    try { await store.stage(await operation(db), saved.id, saved.revision, bytes); }
    catch { failed = true; }
    finally { db.mutationJournal.hook('updating').unsubscribe(fail); }
    const row = await db.blobManifest.where('profileId').equals(profile).first();
    check(failed && row?.state === 'STAGED', 'OPFS fault did not leave staged manifest');
    check(new TextDecoder().decode(await readBlob(db, 'opfs', profile, row.id, bytes.length)) === canary, 'Missing staged bytes');
    return { blobId: row.id, recordId: saved.id, revision: saved.revision, bytes: bytes.length };
  } finally { db.close(); }
}

export async function recoverInterruptedBlob(fault: { blobId: string; recordId: string; revision: number; bytes: number }) {
  const db = await openRecoveryHost();
  try {
    const ctx = await operation(db);
    check(await recoverNormalBlob(db, ctx, fault.blobId, current) === 'staging-cleaned', 'Failed staging recovery');
    check(await recoverNormalBlob(db, ctx, fault.blobId, current) === 'unavailable', 'Recovery was not idempotent');
    let absent = false;
    try { await readBlob(db, 'opfs', profile, fault.blobId, fault.bytes); }
    catch (error) { absent = error instanceof DOMException && error.name === 'NotFoundError'; }
    check(absent, 'Staged OPFS file remains');
    const store = new NormalBlobStore(db, { current, allows: () => true }, 'opfs', 32 * 1024 * 1024);
    const bytes = new TextEncoder().encode(canary);
    const committed = await store.stage(await operation(db), fault.recordId, fault.revision, bytes);
    check(await recoverNormalBlob(db, await operation(db), committed.id, current) === 'intact', 'Committed bytes changed');
    const corrupt = new Uint8Array(bytes);
    corrupt[0] = (corrupt[0] ?? 0) ^ 1;
    await writeBlob(db, 'opfs', profile, committed.id, corrupt);
    check(await recoverNormalBlob(db, await operation(db), committed.id, current) === 'damaged', 'Corrupt bytes accepted');
    const preserved = await readBlob(db, 'opfs', profile, committed.id, bytes.length);
    return { stagedGone: true, damagedPreserved: preserved.every((n, i) => n === corrupt[i]),
      manifestState: (await db.blobManifest.get([profile, committed.id]))?.state };
  } finally { db.close(); }
}
