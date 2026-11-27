import { validOffsets } from '../contracts/domain';
import { resolveLineage } from '../contracts/lineage';
import type { Policy, RecordMetadata } from '../contracts/domain';
import type { KnowledgeDb } from '../storage/db';
export async function currentLineage(db: KnowledgeDb, root: RecordMetadata): Promise<Policy | null> {
  const found = new Map<string, RecordMetadata>();
  const pending = [...root.lineage];
  let edges = 0;
  while (pending.length) {
    const ref = pending.pop()!;
    if (++edges > 1024 || ref.profileId !== root.profileId || ref.id === root.id) return null;
    const row = await db.normalRecords.get([root.profileId,ref.id]);
    if (!row || row.value.metadata.revision !== ref.revision || row.value.metadata.policy.version !== ref.policyVersion) return null;
    // Format-specific locators require Group 05's verified parser handoff; do not guess.
    if (ref.page !== undefined || ref.extractionVersion !== undefined || ref.chunkVersion !== undefined) return null;
    if (ref.contentHash !== undefined && ref.contentHash !== row.value.payload.hash) return null;
    if (ref.offsets) {
      const fields = row.value.payload.fields as {text?:unknown};
      if (typeof fields.text !== 'string' || !validOffsets(fields.text.normalize('NFC').replace(/\r\n?/g,'\n'),ref.offsets.start,ref.offsets.end)) return null;
    }
    if (found.has(ref.id)) continue;
    if (found.size >= 127) return null;
    found.set(ref.id,row.value.metadata);
    pending.push(...row.value.metadata.lineage);
  }
  return resolveLineage(root,[...found.values()]);
}
export async function descendants(db: KnowledgeDb, profileId: string, root: string): Promise<string[]> {
  const found = new Set([root]), pending = [root];
  while (pending.length) {
    const id = pending.pop()!;
    const links = await db.reverseLineage.where('[profileId+sourceId]').equals([profileId,id]).toArray();
    for (const link of links) if (!found.has(link.targetId)) {
      if (found.size >= 10000) throw new Error('CLEANUP_PENDING');
      found.add(link.targetId); pending.push(link.targetId);
    }
  }
  return [...found];
}
