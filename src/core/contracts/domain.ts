import { z } from 'zod';

export const schemaVersion = z.literal(1);
export const identity = z.string().uuid();
export const revision = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const epoch = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const instant = z.string().datetime({ offset: false });
/** A calendar date is never interpreted as midnight UTC. */
export const dateOnly = z.object({
  date: z.string().date(),
  zone: z.string().min(1).max(128).refine(value => {
    if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(value)) return false;
    try { new Intl.DateTimeFormat('en', { timeZone: value }); return true; }
    catch { return false; }
  }, 'Invalid time zone'),
}).strict();
export const kind = z.enum(['note','fact','contact','event','task','receipt','project','document','dataset','chat','secret']);
export const policy = z.object({
  storage: z.enum(['NORMAL','VAULT']),
  egress: z.enum(['NEVER','CIPHERTEXT_ONLY','APPROVED_CLOUD']),
  sync: z.enum(['NEVER','CIPHERTEXT_OPT_IN']),
  version: revision,
}).strict().superRefine((value, ctx) => {
  if (value.storage === 'VAULT' && value.egress === 'APPROVED_CLOUD')
    ctx.addIssue({ code: 'custom', message: 'Invalid storage/egress combination' });
  if (value.egress === 'NEVER' && value.sync !== 'NEVER')
    ctx.addIssue({ code: 'custom', message: 'Invalid sync permission' });
});
export const source = z.object({
  id: identity, profileId: identity, revision, policyVersion: revision,
  extractionVersion: revision.optional(), chunkVersion: revision.optional(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  page: z.number().int().positive().max(100_000).optional(),
  offsets: z.object({ start: epoch, end: epoch }).strict()
    .refine(v => v.start < v.end, 'Invalid offset range').optional(),
}).strict();

export const record = z.object({
  schemaVersion, id: identity, profileId: identity, revision, kind, policy,
  createdAt: instant, updatedAt: instant,
  state: z.enum(['active','superseded','deleted']),
  effective: z.object({ from: instant, to: instant.optional() }).strict()
    .refine(v => !v.to || Date.parse(v.from) < Date.parse(v.to), 'Invalid effective range').optional(),
  lineage: z.array(source).max(128),
  origin: z.enum(['captured','derived']),
}).strict().superRefine((v, ctx) => {
  const invalid = (message: string) => ctx.addIssue({ code: 'custom', message });
  if (Date.parse(v.createdAt) > Date.parse(v.updatedAt)) invalid('Invalid timestamps');
  if (v.kind === 'secret' && (v.policy.storage !== 'VAULT' || v.policy.egress === 'APPROVED_CLOUD' || v.policy.sync !== 'NEVER')) invalid('Invalid secret policy');
  if (v.origin === 'derived' && v.lineage.length === 0) invalid('Missing lineage');
  if (v.lineage.some(s => s.profileId !== v.profileId || s.id === v.id)) invalid('Invalid source scope');
  const handles = v.lineage.map(s => JSON.stringify([s.id, s.revision, s.policyVersion, s.extractionVersion, s.chunkVersion,
    s.contentHash, s.page, s.offsets?.start, s.offsets?.end]));
  if (new Set(handles).size !== handles.length) invalid('Duplicate source handle');
});
export type RecordMetadata = z.infer<typeof record>;
export type Source = z.infer<typeof source>;
export type Policy = z.infer<typeof policy>;

export function validOffsets(text: string, start: number, end: number): boolean {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end > text.length || start >= end) return false;
  const splitsPair = (index: number) => index > 0 && index < text.length &&
    text.charCodeAt(index - 1) >= 0xd800 && text.charCodeAt(index - 1) <= 0xdbff &&
    text.charCodeAt(index) >= 0xdc00 && text.charCodeAt(index) <= 0xdfff;
  return !splitsPair(start) && !splitsPair(end);
}

export function matchesSource(candidate: Source, allowed: Source): boolean {
  return candidate.id === allowed.id && candidate.profileId === allowed.profileId &&
    candidate.revision === allowed.revision && candidate.policyVersion === allowed.policyVersion &&
    candidate.extractionVersion === allowed.extractionVersion && candidate.chunkVersion === allowed.chunkVersion && candidate.contentHash === allowed.contentHash &&
    candidate.page === allowed.page && candidate.offsets?.start === allowed.offsets?.start &&
    candidate.offsets?.end === allowed.offsets?.end;
}

/** Structural check against a host-authorized current record and source allowlist.
 * The caller still owns canonical text resolution and policy authorization.
 */
export function resolveSource(
  candidate: unknown, allowed: readonly Source[], current: RecordMetadata,
  normalizedText?: string,
): Source | null {
  const parsed = source.safeParse(candidate);
  if (!parsed.success || allowed.length > 128 || current.state !== 'active') return null;
  const value = parsed.data;
  if (value.id !== current.id || value.profileId !== current.profileId ||
      value.revision !== current.revision || value.policyVersion !== current.policy.version ||
      current.kind === 'secret' || !allowed.some(item => matchesSource(value, item))) return null;
  if (value.offsets && (normalizedText === undefined ||
      !validOffsets(normalizedText, value.offsets.start, value.offsets.end))) return null;
  return value;
}
