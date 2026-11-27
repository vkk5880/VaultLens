import {z} from 'zod';
import type {Firestore} from 'firebase/firestore';
import {identity} from '../contracts/domain';
import {canonicalEffect} from '../policy/scoped-effect';
import type {EffectAdapter,ScopedEffect} from '../policy/scoped-effect';
import {remoteSettings} from './remote-transaction';
export type SyncInspect=Extract<ScopedEffect,{purpose:'sync-inspect'}>;
const keyIdentity=z.object({version:z.literal(1),namespace:identity,tier:z.enum(['NORMAL','VAULT']),writerDeviceId:identity}).strict();
export type TierInspection=Readonly<{generation:number;enabled:boolean;key:null|{namespace:string;keyId:string;writerDeviceId:string}}>;
/** Return opaque account metadata to the trusted host only. No key material, record contents, or implicit writes. */
export async function prepareInspectAdapter(db:Firestore,expected:SyncInspect,current:()=>boolean,publish:(state:TierInspection)=>void):Promise<EffectAdapter>{
 const sdk=await import('firebase/firestore');
 return {purpose:'sync-inspect',destination:expected.destination,maxBytes:4096,async begin(effect,signal){
  if(effect.purpose!=='sync-inspect'||canonicalEffect(effect)!==canonicalEffect(expected))throw new Error('POLICY_DENIED');
  const check=()=>{if(signal.aborted||!current())throw new Error('STALE_OPERATION');};
  const root='users/'+effect.uid;
  check();const snapshot=await sdk.getDocFromServer(sdk.doc(db,root+'/settings/sync'));check();
  if(!snapshot.exists()){publish({generation:0,enabled:false,key:null});return {status:'complete'};}
  const settings=remoteSettings.parse(snapshot.data()),keyId=effect.tier==='NORMAL'?settings.normalKeyId:settings.vaultKeyId,
   enabled=effect.tier==='NORMAL'?settings.normal:settings.vault;
  let key:TierInspection['key']=null;
  if(keyId){
   const meta=keyIdentity.parse((await sdk.getDocFromServer(sdk.doc(db,root+'/keys/'+keyId))).data());check();
   if(meta.tier!==effect.tier)throw new Error('CONFLICT');
   key={namespace:meta.namespace,keyId,writerDeviceId:meta.writerDeviceId};
  }
  const again=remoteSettings.parse((await sdk.getDocFromServer(sdk.doc(db,root+'/settings/sync'))).data());check();
  if(JSON.stringify(again)!==JSON.stringify(settings))throw new Error('CONFLICT');
  publish({generation:settings.generation,enabled,key});return {status:'complete'};
 }};
}
