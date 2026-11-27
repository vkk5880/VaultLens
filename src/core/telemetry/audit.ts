import {z} from 'zod';
import {identity,epoch} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import type {RuntimeFence} from '../policy/epoch';
import {validFence} from '../policy/epoch';
import {purposes} from '../policy/payload';
import type {EgressPurpose} from '../policy/payload';
import type {ConsentAudit} from '../policy/egress';

const retention=30*24*60*60*1000;
const capacity=1000;
const eventSchema=z.object({id:identity,category:z.enum(purposes),
 outcome:z.enum(['approved','denied','cancelled','failed']),timestamp:z.number().int().nonnegative().safe(),
 policyEpoch:epoch,reason:z.enum(['CONSENT','POLICY_DENIED','CANCELLED','INTERNAL'])}).strict();
export type AuditEvent=z.infer<typeof eventSchema>;

/** Existing canonical local table; profileId is only an internal partition key. */
export class LocalAudit implements ConsentAudit {
 constructor(private readonly db:KnowledgeDb){}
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
   if(event.timestamp>now||event.timestamp<now-retention)throw new Error('INVALID_INPUT');
   const existing=await this.db.audit.limit(capacity+1).toArray();
   if(existing.length>capacity)throw new Error('STORAGE_FULL');
   const valid=existing.filter(row=>row.timestamp>=now-retention&&row.timestamp<=now);
   const remove=existing.filter(row=>!valid.includes(row));
   valid.sort((a,b)=>a.timestamp-b.timestamp||a.id.localeCompare(b.id));
   if(valid.length>=capacity)remove.push(valid[0]!);
   if(remove.length)await this.db.audit.bulkDelete(remove.map(row=>[row.profileId,row.id] as [string,string]));
   await this.db.audit.add({profileId,...event});
  });
 }
 async list(profileId:string):Promise<AuditEvent[]>{
  identity.parse(profileId);
  const now=Date.now(),rows=await this.db.audit.where('profileId').equals(profileId).limit(capacity).toArray();
  return rows.flatMap(row=>{
   const parsed=eventSchema.safeParse({id:row.id,category:row.category,outcome:row.outcome,timestamp:row.timestamp,
    policyEpoch:row.policyEpoch,reason:row.reason});
   return parsed.success&&parsed.data.timestamp>=now-retention&&parsed.data.timestamp<=now?[parsed.data]:[];
  }).sort((a,b)=>b.timestamp-a.timestamp);
 }
 async clear(profileId:string):Promise<void>{
  identity.parse(profileId);await this.db.audit.where('profileId').equals(profileId).delete();
 }
}
