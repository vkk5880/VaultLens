import type {KnowledgeDb} from './db';
import type {OperationContext} from '../contracts/runtime';
import {readEpoch} from './transactions';
import {withWriter} from './writer-lock';

export type ActivitySummary=Readonly<{outcome:'approved'|'denied'|'cancelled'|'failed';timestamp:number}>;
/** No operation IDs, destinations, categories, titles, text or protected record counts leave storage. */
export async function storageActivity(db:KnowledgeDb,ctx:OperationContext,current:()=>boolean){
 return withWriter(ctx.profileId,ctx.signal,()=>db.transaction('r',[db.settings,db.audit],async()=>{
  if(ctx.purpose!=='retrieve'||!current()||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  const rows=await db.audit.where('profileId').equals(ctx.profileId).limit(1001).toArray();
  if(rows.length>1000)throw new Error('QUOTA');
  const activity:ActivitySummary[]=rows.filter(row=>['approved','denied','cancelled','failed'].includes(row.outcome)&&Number.isSafeInteger(row.timestamp)&&row.timestamp>=0)
   .sort((a,b)=>b.timestamp-a.timestamp).slice(0,20).map(({outcome,timestamp})=>({outcome,timestamp}));
  if(!current()||await readEpoch(db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
  return activity;
 }));
}
