import { policy, record, revision } from './domain';
import type { Policy, RecordMetadata } from './domain';

const MAX_NODES = 128;
const MAX_DEPTH = 16;
const MAX_EDGES = 1024;
type Restrictions = Omit<Policy, 'version'>;

/** Intersect permissions, never declassify. A new version is assigned by the canonical writer. */
export function intersectPolicies(inputs: readonly unknown[], version: number): Policy | null {
  if (!revision.safeParse(version).success || !inputs.length || inputs.length > MAX_NODES) return null;
  let storage: Restrictions['storage'] = 'NORMAL';
  let egress: Restrictions['egress'] = 'APPROVED_CLOUD';
  let sync: Restrictions['sync'] = 'CIPHERTEXT_OPT_IN';
  for (const input of inputs) {
    const parsed = policy.safeParse(input);
    if (!parsed.success) return null;
    const value = parsed.data;
    if (value.storage === 'VAULT') storage = 'VAULT';
    if (value.egress === 'NEVER') egress = 'NEVER';
    else if (value.egress === 'CIPHERTEXT_ONLY' && egress !== 'NEVER') egress = 'CIPHERTEXT_ONLY';
    if (value.sync === 'NEVER') sync = 'NEVER';
  }
  if (egress === 'NEVER') sync = 'NEVER';
  const result = policy.safeParse({ storage, egress, sync, version });
  return result.success ? result.data : null;
}

/** Current, host-resolved metadata only. A metadata check is not an authorization grant.
 * Missing, duplicate, stale, cross-profile, secret or cyclic ancestry fails closed.
 */
export function resolveLineage(root: unknown, ancestors: readonly unknown[]): Policy | null {
  if (ancestors.length >= MAX_NODES) return null;
  const parsed = record.safeParse(root);
  if (!parsed.success) return null;
  const target = parsed.data;
  const records = new Map<string, RecordMetadata>([[target.id, target]]);
  for (const entry of ancestors) {
    const item = record.safeParse(entry);
    if (!item.success || records.has(item.data.id) || item.data.profileId !== target.profileId) return null;
    records.set(item.data.id, item.data);
  }
  const active = new Set<string>();
  const heights = new Map<string, number>();
  const restrictions: Policy[] = [];
  let edges = 0;
  const visit = (item: RecordMetadata, depth: number): boolean => {
    if (depth > MAX_DEPTH || active.has(item.id) || item.kind === 'secret' || item.state !== 'active') return false;
    const knownHeight = heights.get(item.id);
    if (knownHeight !== undefined) return depth + knownHeight <= MAX_DEPTH;
    let height = 0;
    active.add(item.id);
    for (const source of item.lineage) {
      if (++edges > MAX_EDGES) return false;
      const current = records.get(source.id);
      if (!current || current.profileId !== source.profileId || current.revision !== source.revision ||
          current.policy.version !== source.policyVersion || !visit(current, depth + 1)) return false;
      height = Math.max(height, 1 + (heights.get(current.id) ?? MAX_DEPTH));
    }
    active.delete(item.id);
    heights.set(item.id, height);
    restrictions.push(item.policy);
    return true;
  };
  if (!visit(target, 0) || heights.size !== records.size) return null;
  return intersectPolicies(restrictions, target.policy.version);
}
