import { schemaCompatible } from '../core/storage/migration-gate';
export type UpdateStatus='current'|'waiting'|'blocked-jobs'|'blocked-contexts'|'blocked-schema'|'close-tabs';
export type UpdateContext=Readonly<{acknowledged:boolean;activeJobs:number;pendingWrites:number;closed:boolean}>;
/** No forced worker activation or cache deletion. The browser activates waiting workers
 * only after old controlled clients have gone away.
 */
export function updateStatus(waiting:boolean,dbVersion:number,range:Readonly<{min:number;max:number}>,
 contexts:readonly UpdateContext[]):UpdateStatus{
 if(!waiting)return 'current';
 if(!schemaCompatible(dbVersion,range))return 'blocked-schema';
 if(contexts.length===0||contexts.some(c=>!c.acknowledged))return 'blocked-contexts';
 if(contexts.some(c=>!Number.isSafeInteger(c.activeJobs)||!Number.isSafeInteger(c.pendingWrites)||
  c.activeJobs!==0||c.pendingWrites!==0))return 'blocked-jobs';
 return contexts.every(c=>c.closed)?'waiting':'close-tabs';
}
