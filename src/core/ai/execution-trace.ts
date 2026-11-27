import type {ComposerMode} from './route-policy';
import type {Mode,Source} from './adapters/hybrid';
export type ExecutionTrace=Readonly<{requested:ComposerMode|'device-only';effective:Mode|null;observed:Source;elapsedMs:number|null;synthesis:boolean}>;
export function executionTrace(input:ExecutionTrace):ExecutionTrace{
 return Object.freeze({...input,elapsedMs:input.elapsedMs!==null&&Number.isFinite(input.elapsedMs)&&input.elapsedMs>=0?Math.round(input.elapsedMs):null});
}
