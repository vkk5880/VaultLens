import type { KnowledgeDb } from './db';
import { POLICY_EPOCH } from './db';
import { epoch } from '../contracts/domain';
export async function readEpoch(db: KnowledgeDb): Promise<number> {
  const value = (await db.settings.get(POLICY_EPOCH))?.value;
  const parsed = epoch.safeParse(value);
  if (!parsed.success) throw new Error('POLICY_DENIED');
  return parsed.data;
}
export async function bumpEpoch(db: KnowledgeDb, current: number): Promise<number> {
  const next = epoch.parse(current + 1);
  await db.settings.put({key:POLICY_EPOCH,value:next});
  return next;
}
export async function nextSequence(db: KnowledgeDb, profileId: string): Promise<number> {
  const key = 'profile:' + profileId + ':sequence';
  const row = await db.settings.get(key);
  const next = epoch.parse((row ? epoch.parse(row.value) : 0) + 1);
  await db.settings.put({key,value:next});
  return next;
}
export async function digestBytes(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes);
  const result = await crypto.subtle.digest('SHA-256', copy);
  return Array.from(new Uint8Array(result), b => b.toString(16).padStart(2,'0')).join('');
}
