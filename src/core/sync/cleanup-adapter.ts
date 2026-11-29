import {z} from 'zod';
import type {Firestore} from 'firebase/firestore';
import {identity,revision} from '../contracts/domain';
import type {EffectAdapter} from '../policy/scoped-effect';
import {remoteRecord,remoteSettings} from './remote-transaction';

export const cleanupIntent=z.object({uid:z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),namespace:identity,
 recordId:identity,tier:z.enum(['NORMAL','VAULT']),generation:revision}).strict();
export type CleanupIntent=z.infer<typeof cleanupIntent>;
const grantSchema=z.object({recordId:identity,namespace:identity,tier:z.enum(['NORMAL','VAULT']),generation:revision,
 intentId:identity,state:z.enum(['active','complete'])}).strict();
/** A separate explicit broker grant covers at most one record and one bounded descendant page per call.
 * Never runs under Device Only. A server generation change blocks ordinary writes before deletion. */
export async function prepareCleanupAdapter(db:Firestore,destination:string,uid:string,
 resolve:(id:string)=>Promise<CleanupIntent|null>,current:()=>boolean):Promise<EffectAdapter>{
 const sdk=await import('firebase/firestore');
 return {purpose:'remote-cleanup',destination,maxBytes:4096,async begin(effect,signal){
  if(effect.purpose!=='remote-cleanup'||effect.destination!==destination)throw new Error('POLICY_DENIED');
  const check=()=>{if(signal.aborted||!current())throw new Error('STALE_OPERATION');};
  check();const intent=cleanupIntent.parse(await resolve(identity.parse(effect.receipt)));
  if(intent.uid!==uid||intent.namespace!==effect.namespace)throw new Error('POLICY_DENIED');
  const root='users/'+uid,rid=intent.recordId;
  const record=sdk.doc(db,root+'/records/'+rid),settings=sdk.doc(db,root+'/settings/sync'),
   grant=sdk.doc(db,root+'/cleanup/'+rid);
  const binding={recordId:rid,namespace:intent.namespace,tier:intent.tier,intentId:effect.receipt};
  const matching=(value:unknown)=>{
   const g=grantSchema.parse(value);
   if(g.recordId!==rid||g.namespace!==intent.namespace||g.tier!==intent.tier||g.intentId!==effect.receipt)
    throw new Error('CONFLICT');
   return g;
  };
  const status=await sdk.runTransaction(db,async tx=>{
   check();const settingsSnap=await tx.get(settings);check();
   if(!settingsSnap.exists())return 'complete' as const;
   const s=remoteSettings.parse(settingsSnap.data());
   const existing=await tx.get(grant);check();
   if(existing.exists()){
    const g=matching(existing.data());
    if(g.state==='complete')return 'complete' as const;
    if(g.generation!==s.generation||(intent.tier==='NORMAL'?s.normal:s.vault))throw new Error('CONFLICT');
    return 'active' as const;
   }
   // Grant creation rules check the existing parent even when ordinary reads have been revoked.
   if(s.generation<intent.generation)throw new Error('CONFLICT');
   const generation=revision.parse(s.generation+1);
   tx.set(settings,{...s,[intent.tier==='NORMAL'?'normal':'vault']:false,generation});
   tx.set(grant,{...binding,generation,state:'active'});
   check();return 'active' as const;
  },{maxAttempts:1});
  check();
  if(status==='complete')return {status:'complete',receipt:effect.receipt};
  for(const name of ['chunks','conflicts']){
   const query=sdk.query(sdk.collection(record,name),sdk.limit(10));
   const children=await sdk.getDocsFromServer(query);check();
   if(!children.empty){
    await sdk.runTransaction(db,async tx=>{
     check();const g=matching((await tx.get(grant)).data());check();
     const s=remoteSettings.parse((await tx.get(settings)).data());check();
     if(g.state!=='active'||g.generation!==s.generation||(intent.tier==='NORMAL'?s.normal:s.vault))
      throw new Error('CONFLICT');
     const snapshots=[];
     for(const child of children.docs){snapshots.push(await tx.get(child.ref));check();}
     for(const child of snapshots){if(child.exists())tx.delete(child.ref);}
     check();
    },{maxAttempts:1});check();
    return {status:'pending',receipt:effect.receipt};
   }
  }
  // A separate server-confirmed empty query is required for both child collections.
  await sdk.runTransaction(db,async tx=>{
   check();const g=matching((await tx.get(grant)).data());check();
   const s=remoteSettings.parse((await tx.get(settings)).data());check();
   const r=await tx.get(record);check();
   if(g.state!=='active'||g.generation!==s.generation||(intent.tier==='NORMAL'?s.normal:s.vault))
    throw new Error('CONFLICT');
   if(r.exists()){
    const value=remoteRecord.parse(r.data());
    if(value.namespace!==intent.namespace||value.tier!==intent.tier)throw new Error('CONFLICT');
    tx.delete(record);
   }
   tx.update(grant,{state:'complete'});check();
  },{maxAttempts:1});
  check();const verified=matching((await sdk.getDocFromServer(grant)).data());check();
  if(verified.state!=='complete'||(await sdk.getDocFromServer(record)).exists())throw new Error('CLEANUP_PENDING');
  check();return {status:'complete',receipt:effect.receipt};
 }};
}
