import { z } from 'zod';
import { identity, revision } from './domain';

export const features = ['localText','localImage','localStructured','cloudText','search','urlContext','live','durableStorage','fts','analytics','sync','speech','embeddings'] as const;
export type Feature = typeof features[number];
const probeState = z.enum(['unknown','probing','ready','unsupported','blocked','temporarilyUnavailable','error']);
const localReadiness = z.enum(['unavailable','downloadable','downloading','ready','error']);
export type ProbeState = z.infer<typeof probeState>;
export type LocalReadiness = z.infer<typeof localReadiness>;
const environmentSchema = z.object({
  sdk: z.string().min(1).max(128), backend: z.string().min(1).max(128),
  model: z.string().min(1).max(128), browser: z.string().min(1).max(128),
  origin: z.string().url().max(512).refine(value => {
    try { const url = new URL(value); return url.origin === value && ['http:', 'https:'].includes(url.protocol); }
    catch { return false; }
  }), profile: identity,
  configVersion: revision,
}).strict();
export type Environment = Readonly<z.infer<typeof environmentSchema>>;
const capabilitySchema = z.object({
  compiled: z.boolean(), execution: z.enum(['local', 'online']),
  probe: probeState,
  localReadiness: localReadiness.optional(),
  connected: z.boolean(), policyAllowed: z.boolean(), consentAllowed: z.boolean(),
  releaseEnabled: z.boolean(), remoteAllowed: z.boolean(),
  evidenceId: z.string().trim().min(1).max(128).optional(),
}).strict();
export type Capability = Readonly<z.infer<typeof capabilitySchema>>;
const localAI = new Set<Feature>(['localText','localImage','localStructured']);
const online = new Set<Feature>(['cloudText','search','urlContext','live','sync']);
const localOnly = new Set<Feature>(['localText','localImage','localStructured','durableStorage','fts','analytics','speech','embeddings']);
function validExecution(feature: Feature, capability: Capability): boolean {
  return (!online.has(feature) || capability.execution === 'online') &&
    (!localOnly.has(feature) || capability.execution === 'local');
}

export function canUse(feature: Feature, capability: Capability | undefined, strict: boolean): boolean {
  if (!features.includes(feature) || typeof strict !== 'boolean') return false;
  const parsed = capabilitySchema.safeParse(capability);
  if (!parsed.success) return false;
  capability = parsed.data;
  if (!capability.compiled || capability.probe !== 'ready' || !capability.evidenceId ||
      !capability.policyAllowed || !capability.consentAllowed || !capability.releaseEnabled || !capability.remoteAllowed) return false;
  if (!validExecution(feature, capability)) return false;
  if (capability.execution === 'online' && (strict || !capability.connected)) return false;
  if (localAI.has(feature) && capability.localReadiness !== 'ready') return false;
  return true;
}
function key(feature: Feature, env: Environment): string {
  return JSON.stringify([feature,env.sdk,env.backend,env.model,env.browser,env.origin,env.profile,env.configVersion]);
}
export class CapabilityRegistry {
  readonly #entries = new Map<string, Capability>();
  constructor(private readonly limit = 128) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1024) throw new Error('Invalid capability limit');
  }
  set(feature: Feature, env: Environment, capability: Capability): void {
    const environment = environmentSchema.safeParse(env);
    const parsed = capabilitySchema.safeParse(capability);
    if (!features.includes(feature) || !environment.success || !parsed.success || !validExecution(feature, parsed.data))
      throw new Error('Invalid capability metadata');
    const id = key(feature, environment.data);
    if (!this.#entries.has(id) && this.#entries.size >= this.limit) throw new Error('Capability capacity reached');
    this.#entries.set(id, Object.freeze(parsed.data));
  }
  get(feature: Feature, env: Environment): Capability | undefined {
    const parsed = environmentSchema.safeParse(env);
    if (!features.includes(feature) || !parsed.success) return undefined;
    return this.#entries.get(key(feature, parsed.data));
  }
  invalidate(): void { this.#entries.clear(); }
}
