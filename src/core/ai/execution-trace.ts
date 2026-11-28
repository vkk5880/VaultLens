import type {ComposerMode} from './route-policy';
import type {Mode,Source} from './adapters/hybrid';
export type ExecutionTrace=Readonly<{
 requested:ComposerMode|'device-only';
 effective:Mode|null;
 observed:Source;
 elapsedMs:number|null;
 synthesis:boolean;
 firstChunkMs?:number|null;
 routeReason?:string;
 budgetStatus?:'within-budget'|'capped'|'exhausted';
 redactionStatus?:'none'|'reviewed-public'|'sanitized';
 outcomeStatus?:'complete'|'partial'|'cancelled'|'error';
 attachmentRefs?:readonly string[];
}>;
export function executionTrace(input:ExecutionTrace):ExecutionTrace{
 const cleanDuration=(value:number|null|undefined)=>
  value!==undefined&&value!==null&&Number.isFinite(value)&&value>=0?Math.round(value):null;
 const refs=input.attachmentRefs?Object.freeze(input.attachmentRefs.filter(r=>typeof r==='string'&&r.length>0&&r.length<=128).slice(0,16)):undefined;
 return Object.freeze({
  requested:input.requested,
  effective:input.effective,
  observed:input.observed,
  elapsedMs:cleanDuration(input.elapsedMs),
  synthesis:input.synthesis,
  ...(input.firstChunkMs!==undefined?{firstChunkMs:cleanDuration(input.firstChunkMs)}:{}),
  ...(input.routeReason!==undefined?{routeReason:input.routeReason.slice(0,128)}:{}),
  ...(input.budgetStatus!==undefined?{budgetStatus:input.budgetStatus}:{}),
  ...(input.redactionStatus!==undefined?{redactionStatus:input.redactionStatus}:{}),
  ...(input.outcomeStatus!==undefined?{outcomeStatus:input.outcomeStatus}:{}),
  ...(refs?{attachmentRefs:refs}:{}),
 });
}