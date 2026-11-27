import {z} from 'zod';
import {requestedMode,observedSource} from '../contracts/runtime';
import {errorCode} from '../contracts/errors';
const count=z.number().int().min(0).max(1000000);
export const executionTrace=z.object({
 requested:requestedMode,effective:requestedMode,observed:observedSource,
 model:z.string().regex(/^[A-Za-z0-9_.-]{1,128}$/),configVersion:z.number().int().positive().safe(),
 elapsedMs:count,firstChunkMs:count.nullable(),stage:z.enum(['rewrite','classify','plan','tool','cloud','synthesis','chat']),
 attempts:z.number().int().min(0).max(8),rounds:z.number().int().min(0).max(4),
 status:z.enum(['complete','partial','blocked','failed','cancelled']),reason:errorCode.optional(),truncated:z.boolean(),
}).strict();
export type ExecutionTrace=z.infer<typeof executionTrace>;
/** Local session memory only; never includes prompts, IDs, model rationale or provider error bodies. */
export class ExecutionHistory{
 #items:ExecutionTrace[]=[];
 append(input:unknown){this.#items.push(executionTrace.parse(input));if(this.#items.length>64)this.#items.shift();}
 read(){return this.#items.map(item=>({...item}));}
 clear(){this.#items.length=0;}
}
