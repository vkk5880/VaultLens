import type { KnowledgeDb } from './db';
import type { BlobManifest } from './schema';

export const MAX_BLOB_BYTES=15*1024*1024;
export const CHUNK_BYTES=256*1024;
export function assertBlobSize(bytes:number) {
 if(!Number.isSafeInteger(bytes)||bytes<1||bytes>MAX_BLOB_BYTES)throw new Error('INVALID_INPUT');
}
export async function reserveBlob(db:KnowledgeDb,manifest:BlobManifest,profileBudget:number) {
 assertBlobSize(manifest.bytes);
 if(!Number.isSafeInteger(profileBudget)||profileBudget<MAX_BLOB_BYTES)throw new Error('INVALID_INPUT');
 // Count both staging and committed allocations, including damaged originals.
 const rows=await db.blobManifest.where('profileId').equals(manifest.profileId).toArray();
 const used=rows.reduce((n,row)=>n+row.bytes,0);
 if(!Number.isSafeInteger(used)||used+manifest.bytes>profileBudget)throw new Error('STORAGE_FULL');
 await db.blobManifest.add(manifest);
}
