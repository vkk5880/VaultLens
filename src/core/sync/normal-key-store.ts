import type {KeyEnvelope} from '../crypto/key-envelope';
import {identity} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import {withWriter} from '../storage/writer-lock';
import {readEpoch} from '../storage/transactions';
import {VaultKeys} from '../crypto/keys';
import {encodeBytes,decodeBytes,webCrypto} from '../crypto/kdf';
import type {AccountScope,AccountSelection} from './account-scope';

export class NormalKeyStore{
 readonly keys:VaultKeys;
 constructor(private readonly db:KnowledgeDb,private readonly accounts:AccountScope){this.keys=new VaultKeys(db);}
 private setting(s:AccountSelection){return 'profile:'+identity.parse(s.profileId)+':normalSyncNamespace:'+s.uid;}
 async has(s:AccountSelection):Promise<boolean>{
  if(!this.accounts.current(s)||s.signal.aborted)return false;
  const row=await this.db.settings.get(this.setting(s));
  if(!row||typeof row.value!=='string')return false;
  const parsed=identity.safeParse(row.value);
  if(!parsed.success)return false;
  return !!(await this.db.keyEnvelopes.get([s.profileId,parsed.data]));
 }
 private async namespace(s:AccountSelection){
  return withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',this.db.settings,async()=>{
   if(!this.accounts.current(s)||s.signal.aborted||await readEpoch(this.db)!==s.policyEpoch||
    (await this.db.settings.get(DEVICE_ONLY))?.value!==false)throw new Error('POLICY_DENIED');
   const id=this.setting(s),row=await this.db.settings.get(id);
   if(row)return identity.parse(row.value);
   throw new Error('POLICY_DENIED');
  }));
 }
 /** New key creation requires confirmed recovery-secret retention by the caller. No remote key upload. */
 async setup(s:AccountSelection,confirmed:boolean,retain?:(material:{secret:string;namespace:string;keyId:string;envelope:KeyEnvelope})=>Promise<boolean>){
  if(!confirmed||!retain||!this.accounts.enabled(s,'NORMAL'))throw new Error('POLICY_DENIED');
  if(await this.has(s))throw new Error('ALREADY_CONFIGURED');
  const namespace=webCrypto().randomUUID(),bytes=webCrypto().getRandomValues(new Uint8Array(32));
  try{
   const secret=encodeBytes(bytes);
   const envelope=await this.keys.prepareNew(namespace,secret),material={secret,namespace,keyId:envelope.keyId,envelope};
   if(!await retain(material)||!this.accounts.enabled(s,'NORMAL'))throw new Error('CANCELLED');
   await this.keys.commitNew(s.profileId,envelope,s.policyEpoch,s.signal,async()=>{
    if(!this.accounts.enabled(s,'NORMAL')||(await this.db.settings.get(DEVICE_ONLY))?.value!==false||
     await this.db.settings.get(this.setting(s)))throw new Error('CONFLICT');
    await this.db.settings.add({key:this.setting(s),value:namespace});
   });
   if(!this.accounts.current(s)||s.signal.aborted)throw new Error('STALE_OPERATION');
   return material;
  }finally{bytes.fill(0);}
 }
 async unlock(s:AccountSelection,secret:string){
  if(!this.accounts.enabled(s,'NORMAL'))throw new Error('POLICY_DENIED');
  const checked=decodeBytes(secret,32,32);checked.fill(0);
  const namespace=await this.namespace(s),{row,key}=await this.keys.authenticate(s.profileId,namespace,secret);
  if(!this.accounts.current(s)||await readEpoch(this.db)!==s.policyEpoch||s.signal.aborted)throw new Error('STALE_OPERATION');
  return {profileId:s.profileId,keyId:row.keyId,namespace,policyEpoch:s.policyEpoch,signal:s.signal,key,
   current:()=>this.accounts.enabled(s,'NORMAL')};
 }
}
