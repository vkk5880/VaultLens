import {z} from 'zod';
import type {Firestore} from 'firebase/firestore';
import {identity,revision} from '../contracts/domain';
import type {EffectAdapter,ScopedEffect} from '../policy/scoped-effect';
import {remoteSettings,remoteDevice} from './remote-transaction';

type Control=Extract<ScopedEffect,{purpose:'sync-control'}>;
const keyIdentity=z.object({version:z.literal(1),namespace:identity,tier:z.enum(['NORMAL','VAULT']),writerDeviceId:identity}).strict();
/** Explicit single-attempt owner transactions. No key bytes or passwords are sent.
 * Admission must independently verify the account, durable intent, tier and key identity. */
export async function prepareSyncControlAdapter(db:Firestore,destination:string,uid:string,
 current:(control:Control)=>boolean):Promise<EffectAdapter>{
 const sdk=await import('firebase/firestore');
 return {purpose:'sync-control',destination,maxBytes:4096,async begin(effect,signal){
  if(effect.purpose!=='sync-control'||effect.destination!==destination||effect.uid!==uid)throw new Error('POLICY_DENIED');
  const check=()=>{if(signal.aborted||!current(effect))throw new Error('STALE_OPERATION');};
  const root='users/'+uid,settings=sdk.doc(db,root+'/settings/sync'),key=sdk.doc(db,root+'/keys/'+effect.keyId),
   device=sdk.doc(db,root+'/devices/'+effect.deviceId);
  check();
  const result=await sdk.runTransaction(db,async tx=>{
   check();const settingsSnap=await tx.get(settings);check();
   if(effect.action==='initialize'){
    if(effect.generation!==0)throw new Error('CONFLICT');
    if(settingsSnap.exists())return {status:'pending',revision:remoteSettings.parse(settingsSnap.data()).generation};
    tx.set(settings,{generation:1,normal:false,vault:false,normalKeyId:null,vaultKeyId:null});
    return {status:'complete',revision:1};
   }
   const s=remoteSettings.parse(settingsSnap.data());
   if(s.generation!==effect.generation)throw new Error('CONFLICT');
   const tier=effect.tier==='NORMAL'?'normal':'vault',slot=effect.tier==='NORMAL'?'normalKeyId':'vaultKeyId';
   if(effect.action==='revoke'){
    if(s[slot]!==effect.keyId)throw new Error('CONFLICT');
    const generation=revision.parse(s.generation+1);check();
    tx.set(settings,{...s,[tier]:false,generation});
    return {status:'complete',revision:generation};
   }
   const k=await tx.get(key);check();
   if(effect.action==='provision'){
    if(s[slot]!==null&&s[slot]!==effect.keyId)return {status:'pending',revision:s.generation};
    if(k.exists()){
     const v=keyIdentity.parse(k.data());
     if(v.namespace!==effect.namespace||v.tier!==effect.tier||v.writerDeviceId!==effect.deviceId)throw new Error('CONFLICT');
    }else{
     if(s[slot]!==null)throw new Error('CONFLICT');
     tx.set(key,{version:1,namespace:effect.namespace,tier:effect.tier,writerDeviceId:effect.deviceId});
    }
    const generation=revision.parse(s.generation+1);check();
    tx.set(settings,{...s,[slot]:effect.keyId,[tier]:true,generation});
    return {status:'complete',revision:generation};
   }
   if(!s[tier]||s[slot]!==effect.keyId)throw new Error('POLICY_DENIED');
   const v=keyIdentity.parse(k.data()),d=await tx.get(device);check();
   if(v.namespace!==effect.namespace||v.tier!==effect.tier||v.writerDeviceId!==effect.deviceId)throw new Error('CONFLICT');
   if(d.exists()){
    const old=remoteDevice.parse(d.data());
    if(old.namespace!==effect.namespace||old.tier!==effect.tier||old.keyId!==effect.keyId)throw new Error('CONFLICT');
   }
   tx.set(device,{generation:s.generation,active:true,namespace:effect.namespace,tier:effect.tier,keyId:effect.keyId});
   return {status:'complete',revision:s.generation};
  },{maxAttempts:1});check();return result;
 }};
}
