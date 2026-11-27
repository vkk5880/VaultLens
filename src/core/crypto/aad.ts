import { z } from 'zod';
import { identity, revision } from '../contracts/domain';

export const envelopeIdentity = z.object({
  version: z.literal(1), purpose: z.enum(['record','blob-manifest','blob-chunk','backup','sync']),
  namespace: identity, tier: z.enum(['NORMAL','VAULT']), id: identity,
  revision, schemaVersion: z.literal(1), keyId: identity,
  manifestId: identity.nullable(), chunkIndex: z.number().int().min(0).max(63).nullable(),
  chunkCount: z.number().int().min(1).max(64).nullable(),
}).strict().superRefine((v,ctx) => {
  const valid = v.purpose === 'blob-chunk'
    ? v.manifestId !== null && v.chunkCount !== null && v.chunkIndex !== null && v.chunkIndex < v.chunkCount
    : v.purpose === 'blob-manifest'
      ? v.manifestId !== null && v.chunkCount !== null && v.chunkIndex === null
      : v.manifestId === null && v.chunkCount === null && v.chunkIndex === null;
  if (!valid) ctx.addIssue({ code: 'custom', message: 'Invalid envelope identity' });
});
export type EnvelopeIdentity = z.infer<typeof envelopeIdentity>;
export function authenticatedData(input: EnvelopeIdentity): Uint8Array<ArrayBuffer> {
  const v = envelopeIdentity.parse(input);
  return new TextEncoder().encode(JSON.stringify([v.version, v.purpose, v.namespace, v.tier, v.id,
    v.revision, v.schemaVersion, v.keyId, v.manifestId, v.chunkIndex, v.chunkCount]));
}
