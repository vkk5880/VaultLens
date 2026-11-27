import { z } from 'zod';
import { epoch, identity, schemaVersion } from './domain';
import { safeError } from './errors';

const fields = { version: schemaVersion, requestId: identity, operationId: identity, profileId: identity, policyEpoch: epoch };
const payload = z.unknown().refine(v => v !== undefined);
const message = z.discriminatedUnion('type', [
  z.object({ ...fields, type: z.literal('REQUEST'), remainingMs: z.number().int().min(0).max(120_000), payload }).strict(),
  z.object({ ...fields, type: z.literal('CANCEL') }).strict(),
  z.object({ ...fields, type: z.literal('RESULT'), payload }).strict(),
  z.object({ ...fields, type: z.literal('ERROR'), error: safeError }).strict(),
]);
export type WireMessage = z.infer<typeof message>;
export type WireIdentity = Pick<WireMessage, 'version' | 'requestId' | 'operationId' | 'profileId' | 'policyEpoch'>;

export function boundedData(input: unknown): boolean {
  let budget = 262_144;
  const seen = new WeakSet<object>();
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 16 || (budget -= 16) < 0) return false;
    if (value === null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string') return (budget -= value.length * 2) >= 0;
    if (typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    if (Array.isArray(value)) return value.length <= 4096 && value.every(v => visit(v, depth + 1));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return false;
    const keys = Object.keys(value);
    if (keys.length > 256) return false;
    return keys.every(key => {
      if (['__proto__','constructor','prototype'].includes(key) || (budget -= key.length * 2) < 0) return false;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return !!descriptor && 'value' in descriptor && visit(descriptor.value, depth + 1);
    });
  };
  try { return visit(input, 0); } catch { return false; }
}

export function parseWire(input: unknown): WireMessage | null {
  if (!boundedData(input)) return null;
  const parsed = message.safeParse(input);
  return parsed.success ? parsed.data : null;
}
export function sameWireIdentity(a: WireIdentity, b: WireIdentity): boolean {
  return a.version === b.version && a.requestId === b.requestId && a.operationId === b.operationId &&
    a.profileId === b.profileId && a.policyEpoch === b.policyEpoch;
}
