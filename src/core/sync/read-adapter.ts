import type {Firestore} from 'firebase/firestore';
import {canonicalEffect} from '../policy/scoped-effect';
import type {EffectAdapter,ScopedEffect} from '../policy/scoped-effect';
import {remoteSettings,remoteRecord,remoteOperation} from './remote-transaction';
import type {SyncOperation} from './sync-envelope';
export type SyncRead=Extract<ScopedEffect,{purpose:'sync-read'}>;
export type RemotePage=Readonly<{operations:readonly SyncOperation[];next:string|null;complete:boolean}>;
const PAGE_SIZE=20;
/** Bounded, explicitly admitted server-only reads. No listeners, SDK cache reads or automatic pagination. */
export async function prepareReadAdapter(db:Firestore,expected:SyncRead,current:()=>boolean,publish:(page:RemotePage)=>void):Promise<EffectAdapter>{
 const sdk=await import('firebase/firestore');
 return {purpose:'sync-read',destination:expected.destination,maxBytes:4096,async begin(effect,signal){
  if(effect.purpose!=='sync-read'||canonicalEffect(effect)!==canonicalEffect(expected))throw new Error('POLICY_DENIED');
  const check=()=>{if(signal.aborted||!current())throw new Error('STALE_OPERATION');};
  const root='users/'+effect.uid,settings=sdk.doc(db,root+'/settings/sync');
  const verify=async()=>{
   check();const value=remoteSettings.parse((await sdk.getDocFromServer(settings)).data());check();
   if(value.generation!==effect.generation||!(effect.tier==='NORMAL'?value.normal&&value.normalKeyId===effect.keyId:value.vault&&value.vaultKeyId===effect.keyId))
    throw new Error('POLICY_DENIED');
  };
  await verify();
  const rows:{recordId:string;data:unknown}[]=[];
  if(effect.recordId){
   const path=root+'/records/'+effect.recordId+(effect.conflictId?'/conflicts/'+effect.conflictId:'');
   const row=await sdk.getDocFromServer(sdk.doc(db,path));check();
   if(row.exists())rows.push({recordId:effect.recordId,data:row.data()});
  }else{
   const clauses=[sdk.where('tier','==',effect.tier),sdk.where('namespace','==',effect.namespace),
    sdk.orderBy(sdk.documentId()),...(effect.after?[sdk.startAfter(effect.after)]:[]),sdk.limit(PAGE_SIZE)];
   const snap=await sdk.getDocsFromServer(sdk.query(sdk.collection(db,root+'/records'),...clauses));check();
   for(const row of snap.docs)rows.push({recordId:row.id,data:row.data()});
  }
  const operations:SyncOperation[]=[];
  for(const row of rows){
   check();const value=remoteRecord.parse(row.data);
   if(value.generation>effect.generation||(effect.conflictId&&value.operationId!==effect.conflictId))throw new Error('CONFLICT');
   operations.push(await remoteOperation(effect.uid,{...effect,recordId:row.recordId},value));
  }
  await verify();check();
  const complete=effect.recordId!==null||rows.length<PAGE_SIZE;
  publish(Object.freeze({operations:Object.freeze(operations),next:complete?null:rows.at(-1)!.recordId,complete}));
  return {status:'complete'};
 }};
}
