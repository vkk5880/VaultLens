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
 private async namespace(s:AccountSelection,create:boolean){
  return withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',this.db.settings,async()=>{
   if(!this.accounts.current(s)||s.signal.aborted||await readEpoch(this.db)!==s.policyEpoch||
    (await this.db.settings.get(DEVICE_ONLY))?.value!==false)throw new Error('POLICY_DENIED');
   const id=this.setting(s),row=await this.db.settings.get(id);
   if(row)return identity.parse(row.value);
   if(!create)throw new Error('POLICY_DENIED');
   const value=webCrypto().randomUUID();await this.db.settings.add({key:id,value});return value;
  }));
 }
 /** New key creation requires confirmed recovery-secret retention by the caller. No remote key upload. */
 async setup(s:AccountSelection,confirmed:boolean){
  if(!confirmed||!this.accounts.enabled(s,'NORMAL'))throw new Error('POLICY_DENIED');
  const namespace=await this.namespace(s,true),bytes=webCrypto().getRandomValues(new Uint8Array(32));
  try{
   const secret=encodeBytes(bytes);
   await this.keys.setup(s.profileId,namespace,secret,s.policyEpoch,s.signal);
   const {row,envelope}=await this.keys.read(s.profileId,namespace);
   if(!this.accounts.current(s)||s.signal.aborted)throw new Error('STALE_OPERATION');
   return {secret,namespace,keyId:row.keyId,envelope};
  }finally{bytes.fill(0);}
 }
 async unlock(s:AccountSelection,secret:string){
  if(!this.accounts.enabled(s,'NORMAL'))throw new Error('POLICY_DENIED');
  const checked=decodeBytes(secret,32,32);checked.fill(0);
  const namespace=await this.namespace(s,false),{row,key}=await this.keys.authenticate(s.profileId,namespace,secret);
  if(!this.accounts.current(s)||await readEpoch(this.db)!==s.policyEpoch||s.signal.aborted)throw new Error('STALE_OPERATION');
  return {profileId:s.profileId,keyId:row.keyId,namespace,policyEpoch:s.policyEpoch,signal:s.signal,key,
   current:()=>this.accounts.enabled(s,'NORMAL')};
 }
}
