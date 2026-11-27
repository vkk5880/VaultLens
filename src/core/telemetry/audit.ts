import {z} from 'zod';
import {identity,epoch} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import type {RuntimeFence} from '../policy/epoch';
import {validFence} from '../policy/epoch';
import {purposes} from '../policy/payload';
import type {EgressPurpose} from '../policy/payload';
import type {ConsentAudit} from '../policy/egress';

const day=24*60*60*1000;
const maximumCapacity=1000;
export type AuditBounds=Readonly<{days:number;maxEvents:number}>;
const eventSchema=z.object({id:identity,category:z.enum(purposes),
 outcome:z.enum(['approved','denied','cancelled','failed']),timestamp:z.number().int().nonnegative().safe(),
 policyEpoch:epoch,reason:z.enum(['CONSENT','POLICY_DENIED','CANCELLED','INTERNAL'])}).strict();
export type AuditEvent=z.infer<typeof eventSchema>;

/** Existing canonical local table; profileId is only an internal partition key. */
export class LocalAudit implements ConsentAudit {
 private readonly retention:number;
 private readonly capacity:number;
 constructor(private readonly db:KnowledgeDb,bounds:AuditBounds={days:30,maxEvents:1000}){
  if(!Number.isSafeInteger(bounds.days)||bounds.days<1||bounds.days>30||!Number.isSafeInteger(bounds.maxEvents)||bounds.maxEvents<1||bounds.maxEvents>maximumCapacity)
   throw new Error('INVALID_INPUT');
  this.retention=bounds.days*day;this.capacity=bounds.maxEvents;
 }
 private async prune(now:number,reserve:number){
  const existing=await this.db.audit.limit(maximumCapacity+1).toArray();
  if(existing.length>maximumCapacity)throw new Error('STORAGE_FULL');
  const valid=existing.filter(row=>row.timestamp>=now-this.retention&&row.timestamp<=now);
  const remove=existing.filter(row=>!valid.includes(row));
  valid.sort((a,b)=>a.timestamp-b.timestamp||a.id.localeCompare(b.id));
  remove.push(...valid.slice(0,Math.max(0,valid.length-this.capacity+reserve)));
  if(remove.length)await this.db.audit.bulkDelete(remove.map(row=>[row.profileId,row.id] as [string,string]));
 }
 async record(fence:RuntimeFence,purpose:EgressPurpose):Promise<void>{
  if(!validFence(fence))throw new Error('POLICY_DENIED');
  await this.append(fence.profileId,{id:crypto.randomUUID(),category:purpose,outcome:'approved',
   timestamp:Date.now(),policyEpoch:fence.policyEpoch,reason:'CONSENT'});
 }
 async outcome(fence:RuntimeFence,purpose:EgressPurpose,outcome:'denied'|'cancelled'|'failed'):Promise<void>{
  if(!validFence(fence))return;
  await this.append(fence.profileId,{id:crypto.randomUUID(),category:purpose,outcome,timestamp:Date.now(),
   policyEpoch:fence.policyEpoch,reason:outcome==='denied'?'POLICY_DENIED':outcome==='cancelled'?'CANCELLED':'INTERNAL'});
 }
 async append(profileId:string,input:unknown):Promise<void>{
  identity.parse(profileId);
  const event=eventSchema.parse(input);
  await this.db.transaction('rw',this.db.audit,async()=>{
   const now=Date.now();
   if(event.timestamp>now||event.timestamp<now-this.retention)throw new Error('INVALID_INPUT');
   await this.prune(now,1);
   await this.db.audit.add({profileId,...event});
  });
 }
 async list(profileId:string):Promise<AuditEvent[]>{
  identity.parse(profileId);
  const now=Date.now(),rows=await this.db.transaction('rw',this.db.audit,async()=>{
   await this.prune(now,0);return this.db.audit.where('profileId').equals(profileId).limit(this.capacity).toArray();
  });
  return rows.flatMap(row=>{
   const parsed=eventSchema.safeParse({id:row.id,category:row.category,outcome:row.outcome,timestamp:row.timestamp,
    policyEpoch:row.policyEpoch,reason:row.reason});
   return parsed.success&&parsed.data.timestamp>=now-this.retention&&parsed.data.timestamp<=now?[parsed.data]:[];
  }).sort((a,b)=>b.timestamp-a.timestamp);
 }
 async clear(profileId:string):Promise<void>{
  identity.parse(profileId);await this.db.audit.where('profileId').equals(profileId).delete();
 }
}
