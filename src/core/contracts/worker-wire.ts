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

export type WireLimits = Readonly<{ jsonBytes: number; binaryBytes: number }>;
export const defaultWireLimits: WireLimits = Object.freeze({ jsonBytes: 262_144, binaryBytes: 0 });
export function validWireLimits(limits: WireLimits): boolean {
  return Number.isSafeInteger(limits.jsonBytes) && limits.jsonBytes >= 512 && limits.jsonBytes <= 262_144 &&
    Number.isSafeInteger(limits.binaryBytes) && limits.binaryBytes >= 0 && limits.binaryBytes <= 16_777_216;
}
export function boundedData(input: unknown, maxBytes = defaultWireLimits.jsonBytes): boolean {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > defaultWireLimits.jsonBytes) return false;
  let budget = maxBytes;
  const seen = new Set<object>();
  // Conservative UTF-8 JSON bound, without allocating an encoded copy.
  const chargeString = (value: string): boolean => {
    if (value.length > budget) return false;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < value.length) {
        const low = value.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          i++;
          if ((budget -= 4) < 0) return false;
          continue;
        }
      }
      const bytes = code < 0x20 || (code >= 0xd800 && code <= 0xdfff) ? 6
        : code === 0x22 || code === 0x5c ? 2
        : code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
      if ((budget -= bytes) < 0) return false;
    }
    return true;
  };
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 16 || (budget -= 32) < 0) return false;
    if (value === null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value === 'string') return chargeString(value);
    if (typeof value !== 'object' || seen.has(value)) return false;
    seen.add(value);
    try {
      if (Array.isArray(value)) {
        if (value.length > 4096 || Reflect.ownKeys(value).length !== value.length + 1) return false;
        for (let i = 0; i < value.length; i++) {
          const descriptor = Object.getOwnPropertyDescriptor(value, String(i));
          if (!descriptor?.enumerable || !('value' in descriptor) || !visit(descriptor.value, depth + 1)) return false;
        }
        return true;
      }
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return false;
      const keys = Reflect.ownKeys(value);
      if (keys.length > 256) return false;
      return keys.every(key => {
        if (typeof key !== 'string' || ['__proto__','constructor','prototype'].includes(key) || !chargeString(key)) return false;
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        return !!descriptor?.enumerable && 'value' in descriptor && visit(descriptor.value, depth + 1);
      });
    } finally {
      seen.delete(value);
    }
  };
  try { return visit(input, 0); } catch { return false; }
}

/** Only a direct, explicitly budgeted ArrayBuffer payload may be transferred.
 * Nested buffers, views, shared memory, ports and other transferable objects are denied.
 */
function validBuffer(payload: unknown, limits: WireLimits): payload is ArrayBuffer {
  return payload instanceof ArrayBuffer && Object.getPrototypeOf(payload) === ArrayBuffer.prototype &&
    payload.byteLength >= 1 && payload.byteLength <= limits.binaryBytes &&
    Reflect.ownKeys(payload).length === 0 && !('resizable' in payload && payload.resizable);
}
export function payloadTransfer(payload: unknown, limits: WireLimits): ArrayBuffer[] {
  return validWireLimits(limits) && validBuffer(payload, limits) ? [payload] : [];
}
export function parseWire(input: unknown, limits = defaultWireLimits): WireMessage | null {
  try {
    if (!validWireLimits(limits)) return null;
    if (!boundedData(input, limits.jsonBytes)) {
      if (!limits.binaryBytes || !input || typeof input !== 'object' ||
          Object.getPrototypeOf(input) !== Object.prototype) return null;
      const payload = Object.getOwnPropertyDescriptor(input, 'payload');
      if (!payload?.enumerable || !('value' in payload) || !validBuffer(payload.value, limits)) return null;
      const control: Record<string, unknown> = {};
      for (const key of Reflect.ownKeys(input)) {
        if (typeof key !== 'string' || ['__proto__','constructor','prototype'].includes(key)) return null;
        const field = Object.getOwnPropertyDescriptor(input, key);
        if (!field?.enumerable || !('value' in field)) return null;
        control[key] = key === 'payload' ? null : field.value;
      }
      if (!boundedData(control, limits.jsonBytes)) return null;
    }
    const parsed = message.safeParse(input);
    return parsed.success ? parsed.data : null;
  } catch { return null; }
}
export function sameWireIdentity(a: WireIdentity, b: WireIdentity): boolean {
  return a.version === b.version && a.requestId === b.requestId && a.operationId === b.operationId &&
    a.profileId === b.profileId && a.policyEpoch === b.policyEpoch;
}
