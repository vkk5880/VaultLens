export const features = ['localText','localImage','localStructured','cloudText','search','urlContext','live','durableStorage','fts','analytics','sync','speech','embeddings'] as const;
export type Feature = typeof features[number];
export type ProbeState = 'unknown' | 'probing' | 'ready' | 'unsupported' | 'blocked' | 'temporarilyUnavailable' | 'error';
export type LocalReadiness = 'unavailable' | 'downloadable' | 'downloading' | 'ready' | 'error';
export type Environment = Readonly<{ sdk: string; backend: string; model: string; browser: string; origin: string; profile: string; configVersion: number }>;
export type Capability = Readonly<{
  compiled: boolean; probe: ProbeState; localReadiness?: LocalReadiness;
  connected: boolean; policyAllowed: boolean; consentAllowed: boolean;
  releaseEnabled: boolean; remoteAllowed: boolean; evidenceId?: string;
}>;
const localAI = new Set<Feature>(['localText','localImage','localStructured']);
const online = new Set<Feature>(['cloudText','search','urlContext','live','sync']);

export function canUse(feature: Feature, capability: Capability | undefined, strict: boolean): boolean {
  if (!capability?.compiled || capability.probe !== 'ready' || !capability.evidenceId ||
      !capability.policyAllowed || !capability.consentAllowed || !capability.releaseEnabled || !capability.remoteAllowed) return false;
  if (online.has(feature) && (strict || !capability.connected)) return false;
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
    const id = key(feature, env);
    if (!this.#entries.has(id) && this.#entries.size >= this.limit) throw new Error('Capability capacity reached');
    this.#entries.set(id, Object.freeze({ ...capability }));
  }
  get(feature: Feature, env: Environment): Capability | undefined { return this.#entries.get(key(feature, env)); }
  invalidate(): void { this.#entries.clear(); }
}
