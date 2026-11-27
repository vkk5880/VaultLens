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

export type UpdateReport=Readonly<{epoch:number;dbVersion:number;acknowledged:boolean;activeJobs:number;pendingWrites:number}>;
const REPORT_AGE_MS=10000, MAX_CONTEXTS=128;
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
type ReportEntry=Readonly<{report:UpdateReport;observedAt:number}>;
/** Advisory only: never calls skipWaiting or authorizes writes. Unknown and stale
 * contexts block the close-tabs recommendation until they report or leave. */
export class UpdateContextRegistry{
 #reports=new Map<string,ReportEntry>();
 report(clientId:string,value:unknown,epoch:number,now:number):boolean{
  if(!clientId||!value||typeof value!=='object'||!count(epoch)||!count(now))return false;
  const r=value as Partial<UpdateReport>;
  if(r.epoch!==epoch||!count(r.dbVersion)||r.dbVersion<1||typeof r.acknowledged!=='boolean'||
   !count(r.activeJobs)||!count(r.pendingWrites)||(!this.#reports.has(clientId)&&this.#reports.size>=MAX_CONTEXTS))return false;
  this.#reports.set(clientId,{report:{epoch,dbVersion:r.dbVersion,acknowledged:r.acknowledged,
   activeJobs:r.activeJobs,pendingWrites:r.pendingWrites},observedAt:now});
  return true;
 }
 status(clients:readonly {id:string;type:string}[],epoch:number,range:Readonly<{min:number;max:number}>,now:number):UpdateStatus{
  const ids=new Set(clients.map(c=>c.id));
  for(const [id,entry] of this.#reports)if(!ids.has(id)||entry.report.epoch!==epoch||
   now<entry.observedAt||now-entry.observedAt>=REPORT_AGE_MS)this.#reports.delete(id);
  if(!clients.length||clients.length>MAX_CONTEXTS||clients.some(c=>c.type!=='window'||!this.#reports.has(c.id)))return 'blocked-contexts';
  const reports=clients.map(c=>this.#reports.get(c.id)!.report);
  if(reports.some(r=>!schemaCompatible(r.dbVersion,range)))return 'blocked-schema';
  return updateStatus(true,reports[0]!.dbVersion,range,reports.map(r=>({...r,closed:false})));
 }
}
