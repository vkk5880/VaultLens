import type {KnowledgeDb} from '../storage/db';
import {rowSchema} from './outbox';
import {parseOperation} from './sync-envelope';
import type {Tier} from './account-scope';

/** Caller holds the canonical writer transaction. Never dispatch remote cleanup here. */
export async function fenceSyncOutbox(db:KnowledgeDb,profileId:string,recordId:string,tier:Tier){
 const rows=await db.outbox.where('profileId').equals(profileId).limit(1001).toArray();
 if(rows.length>1000)throw new Error('QUOTA');
 const remote=new Map<string,{uid:string;namespace:string;recordId:string;tier:Tier;generation:number}>();
 for(const raw of rows){
  const row=rowSchema.parse(raw),op=parseOperation(row.wire);
  if(op.recordId!==recordId||op.tier!==tier)continue;
  if(row.attempts>0||['confirmed','uncertain','conflict','resolved'].includes(row.state)){
   const key=op.uid+':'+op.namespace,prior=remote.get(key);
   if(!prior||prior.generation<op.generation)remote.set(key,{uid:op.uid,namespace:op.namespace,recordId,tier,generation:op.generation});
  }
  await db.outbox.delete([profileId,row.id]);
 }
 for(const intent of remote.values())await db.settings.add({key:'sync:cleanup:'+profileId+':'+crypto.randomUUID(),value:JSON.stringify(intent)});
}
