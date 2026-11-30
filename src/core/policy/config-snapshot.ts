import { z } from 'zod';
export const CONFIG_MAX_AGE = 24 * 60 * 60 * 1000;
export const CONFIG_SNAPSHOT_KEY='origin:routingConfig';
const bounded = (max: number) => z.number().int().min(0).max(max);
const MODEL_SLUG_REGEX = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/i;
const configSchema = z.object({
 cloud_enabled: z.boolean(), default_mode: z.enum(['auto','prefer-device','sanitize-cloud','prefer-cloud','cloud-only']),
 cloud_model: z.string().min(1).max(100).regex(MODEL_SLUG_REGEX),
 cloud_models: z.array(z.string().min(1).max(100).regex(MODEL_SLUG_REGEX)).min(1).max(16).readonly().optional(),
 confidence_threshold: bounded(100), long_prompt_chars: bounded(4000), max_file_bytes: bounded(15728640),
 max_agent_steps: bounded(4), search_enabled: z.boolean(), url_context_enabled: z.boolean(),
 live_enabled: z.boolean(), sync_enabled: z.boolean(), emergency_local_only: z.boolean(), max_cloud_retries: bounded(2),
}).strict();
export type RoutingConfig = Readonly<z.infer<typeof configSchema>>;
export const DEFAULT_CONFIG: RoutingConfig = Object.freeze({
 cloud_enabled:true, default_mode:'auto', cloud_model:'gemini-4-hydrogen',
 cloud_models:Object.freeze(['gemini-4-hydrogen','gemini-4-carbon','gemini-4-neon','gemini-3.8-flash']),
 confidence_threshold:75,
 long_prompt_chars:4000, max_file_bytes:15728640, max_agent_steps:4, search_enabled:true,
 url_context_enabled:true, live_enabled:true, sync_enabled:true, emergency_local_only:false, max_cloud_retries:2,
});
const wire = z.object({ schema:z.literal(1), version:z.number().int().positive().safe(), config:configSchema }).strict();
export type ConfigSnapshot = Readonly<{project:string;version:number;fetchedAt:number;config:RoutingConfig}>;
export type VerifiedRouting = Readonly<{ models:readonly string[]; cloud:boolean; search:boolean; urlContext:boolean; live:boolean; sync:boolean }>;
export type EffectiveConfig = Readonly<{
 config: RoutingConfig;
 source: 'defaults' | 'fresh' | 'stale';
 version: number;
 fetchedAt: number | null;
 defaultModel?: string;
 models?: readonly string[];
 cloud: boolean;
 search: boolean;
 urlContext: boolean;
 live: boolean;
 sync: boolean;
}>;
export function parseConfig(input:unknown, project:string, fetchedAt:number, now:number):ConfigSnapshot|null {
 const parsed=wire.safeParse(input);
 if(!parsed.success||!project||!Number.isSafeInteger(now)||!Number.isSafeInteger(fetchedAt)||
  fetchedAt<=0||fetchedAt>now||now-fetchedAt>=CONFIG_MAX_AGE||
  parsed.data.config.long_prompt_chars===0||parsed.data.config.max_agent_steps===0) return null;
 const normalizedConfig:RoutingConfig=Object.freeze({
  ...parsed.data.config,
  ...(parsed.data.config.cloud_models?{cloud_models:Object.freeze([...parsed.data.config.cloud_models])}:{}),
 });
 return Object.freeze({project,version:parsed.data.version,fetchedAt,config:normalizedConfig});
}
export function effectiveConfig(snapshot:ConfigSnapshot|null, project:string, now:number, verified:VerifiedRouting,
 strict:boolean, localKill:boolean, lastObservedTime=now):EffectiveConfig {
 const fresh=!!snapshot&&snapshot.project===project&&Number.isSafeInteger(now)&&now>=lastObservedTime&&
  now>=snapshot.fetchedAt&&now-snapshot.fetchedAt<CONFIG_MAX_AGE;
 const config=fresh&&snapshot?snapshot.config:DEFAULT_CONFIG;
 const cloud=!!fresh&&!strict&&!localKill&&!config.emergency_local_only&&config.cloud_enabled&&
  verified.cloud&&verified.models.includes(config.cloud_model);
 const models=Object.freeze(config.cloud_models&&config.cloud_models.length>0?[...config.cloud_models]:[config.cloud_model]);
 return Object.freeze({config, source:!snapshot?'defaults':fresh?'fresh':'stale',
  version:fresh?snapshot?.version??0:0, fetchedAt:snapshot?.fetchedAt??null,
  defaultModel:config.cloud_model, models,
  cloud,search:cloud&&config.search_enabled&&verified.search,urlContext:cloud&&config.url_context_enabled&&verified.urlContext,
  live:cloud&&config.live_enabled&&verified.live,
  sync:cloud&&config.sync_enabled&&verified.sync});
}
/** A remote snapshot can never expand a compiled or previously approved operation. */
export function configChanged(previous:ConfigSnapshot|null,next:ConfigSnapshot):boolean {
 return !previous||previous.project!==next.project||previous.version!==next.version||
  JSON.stringify(previous.config)!==JSON.stringify(next.config);
}

/** Durable history may be expired, but never malformed or from another project. */
export function decodeStoredConfig(value:unknown,project:string,now:number,allowExpired=false):ConfigSnapshot|null{
 try{
  if(typeof value!=='string'||value.length>8192)return null;
  const stored=JSON.parse(value) as {project:string;version:number;fetchedAt:number;config:unknown};
  if(stored.project!==project||!Number.isSafeInteger(stored.fetchedAt)||stored.fetchedAt>now)return null;
  return parseConfig({schema:1,version:stored.version,config:stored.config},project,stored.fetchedAt,allowExpired?stored.fetchedAt:now);
 }catch{return null;}
}
