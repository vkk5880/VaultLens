import type {BackupSelection} from '../storage/backup-export';
import type {Auth} from 'firebase/auth';
import type {Firestore} from 'firebase/firestore';
import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import type {PrivacyRuntime} from '../policy/host-runtime';
import type {EffectAdapter,EffectRequest,ScopedEffect,EffectApproval} from '../policy/scoped-effect';
import type {GrantBinding} from '../policy/consent';
import type {FirebaseOnlineController} from '../../firebase/online-controller';
import {ONLINE_FIREBASE_APP_NAME,prepareSessionServices} from '../../firebase/session-services';
import {
 prepareAccountSelectionAdapter,
 readGoogleProfileMetadata,
 selectedGoogleIdentity,
 signOutGoogle,
 waitForPersistedGoogleUser,
} from '../../firebase/auth';
import type {SelectionOutcome} from '../../firebase/auth';
import {
 GOOGLE_AUTH_SESSION_STORAGE_KEY,
 type PersistedGoogleAuthSession,
} from '../policy/server-models-and-privacy';
import {AccountScope,googleIdentity} from './account-scope';
import type {AccountSelection,Tier} from './account-scope';
import {NormalKeyStore} from './normal-key-store';
import {prepareSyncAdapter,prepareReceiptAdapter} from './firestore-store';
import {prepareSyncControlAdapter} from './control-adapter';
import {prepareCleanupAdapter,cleanupIntent} from './cleanup-adapter';
import {verifyQueuedNormalSync,verifyQueuedVaultSync} from './authority';
import type {VaultQueueProof} from './authority';
import {parseBrokerEnvelope} from './sync-envelope';
import {readEpoch} from '../storage/transactions';
import {readQueued,rowSchema,reviewedWire} from './outbox';
import {reviewQueueRow,verifyNormalQueue,commitQueueReview} from './queue-review';
import {parseOperation,syncHeader} from './sync-envelope';
import {withWriter} from '../storage/writer-lock';
import {SyncEngine} from './engine';
import {readRevocation,pendingSyncActions} from './revocation';
import type {BackupAuthority} from '../storage/backup-snapshot';
import {prepareReadAdapter} from './read-adapter';
import type {SyncRead,RemotePage} from './read-adapter';
import {prepareInspectAdapter} from './inspect-adapter';
import type {SyncInspect,TierInspection} from './inspect-adapter';
import {identity,revision} from '../contracts/domain';
import {canonicalEffect,effectAcknowledgement} from '../policy/scoped-effect';
import type {SyncHeader} from './sync-envelope';
import type {Source} from '../contracts/domain';
import {reviewConflict} from './conflict-review';
import type {ReviewConflict} from './conflict-review';
import type {VaultRecord} from '../crypto/vault-repository';
import {reconcileWriterGeneration} from './writer-recovery';
import type {SyncOperation} from './sync-envelope';
import {confirmRecoverySnapshot} from './recovery-snapshot';
import {recoverPage} from './recovery-read';
import type {RecoveryBatch} from './recovery-read';
import {prepareNormalSync} from './sync-crypto';
import type {NormalRecord} from '../storage/schema';
import type {SyncEncryptionAccess} from './sync-crypto';
import type {KeyEnvelope} from '../crypto/key-envelope';
import type {VaultSession} from '../crypto/vault-session';
import {BackupExports} from '../storage/backup-export';
import type {DerivedAnalyticsExportProof} from '../policy/effect-authority';
import {createDerivedAnalyticsExportEffect} from '../tools/analytics-export';

type Control=Extract<ScopedEffect,{purpose:'sync-control'}>;
type Approved={effect:ScopedEffect;binding:GrantBinding;check:()=>boolean};
type DerivedAnalyticsIntent={receipt:DerivedAnalyticsExportProof;effect:Extract<ScopedEffect,{purpose:'user-transfer';encoding:'derived-analytics-csv'}>;check:()=>boolean};
type StoredGoogleAuthSession=PersistedGoogleAuthSession&{
 readonly profileId?:string;
};

function nonEmptyField(value:unknown):string|null{
 if(typeof value!=='string')return null;
 const trimmed=value.trim();
 return trimmed.length>0?trimmed:null;
}

function parsePersistedGoogleAuthSession(raw:unknown,expectedProfileId:string):StoredGoogleAuthSession|null{
 let parsed:unknown=raw;
 if(typeof raw==='string'){
  try{parsed=JSON.parse(raw);}catch{return null;}
 }
 if(typeof parsed!=='object'||parsed===null)return null;
 const candidate=parsed as {
  profileId?:unknown;
  uid?:unknown;
  email?:unknown;
  displayName?:unknown;
  photoURL?:unknown;
  updatedAt?:unknown;
 };
 if(candidate.profileId!==undefined&&candidate.profileId!==null){
  if(typeof candidate.profileId!=='string'||candidate.profileId!==expectedProfileId)return null;
 }
 const validated=googleIdentity.safeParse({
  uid:candidate.uid,
  provider:'google.com',
  anonymous:false,
 });
 if(!validated.success)return null;
 return Object.freeze({
  profileId:expectedProfileId,
  uid:validated.data.uid,
  email:nonEmptyField(candidate.email),
  displayName:nonEmptyField(candidate.displayName),
  photoURL:nonEmptyField(candidate.photoURL),
  updatedAt:typeof candidate.updatedAt==='number'&&Number.isFinite(candidate.updatedAt)?candidate.updatedAt:Date.now(),
 });
}

export interface SyncRelease {
 current():boolean;
 authDestination:string;
 firestoreDestination:string;
 backupCurrent?():boolean;
}
export interface ConnectedSyncAccount {
 readonly uid:string;
 readonly email:string|null;
 readonly displayName:string|null;
 readonly photoURL?:string|null|undefined;
}
/** Trusted host composition. UI sees only outcomes, not Firebase handles, grants or keys.
 * All actual SDK initialization and network methods run inside an admitted effect.
 */
export class SyncSessionHost{
 readonly adapters=new Map<string,EffectAdapter>();
 readonly accounts=new AccountScope(()=>{this.#selection=null;this.#account=null;this.#proof=null;});
 readonly keys:NormalKeyStore;
 readonly backups:BackupExports;
 #listeners=new Set<()=>void>();
 #selection:AccountSelection|null=null;
 #account:ConnectedSyncAccount|null=null;
 #proof:VaultQueueProof|null=null;
 #intent:Approved|null=null;
 #derivedAnalytics:DerivedAnalyticsIntent|null=null;
 #queueBusy=false;
 #auth:Auth|null=null;
 #firestore:Firestore|null=null;
 #runtime:PrivacyRuntime|null=null;
 #controller:FirebaseOnlineController|null=null;
 #services:Awaited<ReturnType<typeof prepareSessionServices>>|null=null;
 constructor(private readonly db:KnowledgeDb,private readonly profileId:string,private readonly release:SyncRelease){
  this.keys=new NormalKeyStore(db,this.accounts);this.backups=new BackupExports(db);
  if(this.release.current()&&identity.safeParse(this.profileId).success){
   const saved=this.readPersistedGoogleSession();
   if(saved){
    const hydratedSelection=this.accounts.select(
     this.profileId,
     {uid:saved.uid,provider:'google.com',anonymous:false},
     0,
     true,
    );
    const hydratedAccount:ConnectedSyncAccount=Object.freeze({
     uid:saved.uid,
     email:saved.email,
     displayName:saved.displayName,
     photoURL:saved.photoURL??null,
    });
    this.#selection=hydratedSelection;
    this.#account=hydratedAccount;
    void readEpoch(this.db).then(ep=>{
     if(this.#selection!==hydratedSelection||!this.release.current())return;
     if(ep!==hydratedSelection.policyEpoch){
      const normalEnabled=this.accounts.enabled(hydratedSelection,'NORMAL');
      const vaultEnabled=this.accounts.enabled(hydratedSelection,'VAULT');
      const aligned=this.accounts.select(
       this.profileId,
       {uid:saved.uid,provider:'google.com',anonymous:false},
       ep,
       true,
      );
      this.#selection=aligned;
      this.#account=hydratedAccount;
      if(normalEnabled)this.accounts.optIn(aligned,'NORMAL',true,true,this.enabled);
      if(vaultEnabled)this.accounts.optIn(aligned,'VAULT',true,true,this.enabled);
      this.syncRuntimeAccountGeneration();
      this.changed();
     }
    }).catch(()=>{});
   }
  }
 }
 private get googleAccountSettingsKey():string{return 'sync:googleAccount:'+this.profileId;}
 private get googleSignedOutSettingsKey():string{return 'sync:googleSignedOut:'+this.profileId;}
 private readPersistedGoogleSession():StoredGoogleAuthSession|null{
  try{
   const storage=typeof globalThis!=='undefined'?globalThis.localStorage:undefined;
   const raw=storage?storage.getItem(GOOGLE_AUTH_SESSION_STORAGE_KEY):null;
   if(!raw)return null;
   return parsePersistedGoogleAuthSession(raw,this.profileId);
  }catch{
   return null;
  }
 }
 private writePersistedGoogleSession(account:ConnectedSyncAccount,updatedAt=Date.now()):StoredGoogleAuthSession{
  const payload:StoredGoogleAuthSession=Object.freeze({
   profileId:this.profileId,
   uid:account.uid,
   email:account.email,
   displayName:account.displayName,
   photoURL:account.photoURL??null,
   updatedAt,
  });
  try{
   const storage=typeof globalThis!=='undefined'?globalThis.localStorage:undefined;
   storage?.setItem(GOOGLE_AUTH_SESSION_STORAGE_KEY,JSON.stringify(payload));
  }catch{
   // Ignore storage quota or restricted environment errors
  }
  return payload;
 }
 private clearPersistedGoogleSession():void{
  try{
   const storage=typeof globalThis!=='undefined'?globalThis.localStorage:undefined;
   storage?.removeItem(GOOGLE_AUTH_SESSION_STORAGE_KEY);
  }catch{
   // Ignore restricted environment storage errors
  }
 }
 private syncRuntimeAccountGeneration():void{
  if(!this.#runtime||!this.#selection)return;
  try{
   this.#runtime.prepareAccountGeneration(this.#selection.generation);
  }catch{
   // Runtime already at or past current account generation
  }
 }
 private async resolveExistingOnlineAuth():Promise<Auth|null>{
  if(this.#auth)return this.#auth;
  try{
   const appSdk=await import('firebase/app');
   const existingApp=appSdk.getApps().find(a=>a.name===ONLINE_FIREBASE_APP_NAME);
   if(!existingApp)return null;
   const authSdk=await import('firebase/auth');
   try{
    this.#auth=authSdk.initializeAuth(existingApp,{
     persistence:[
      authSdk.indexedDBLocalPersistence,
      authSdk.browserLocalPersistence,
      authSdk.inMemoryPersistence,
     ],
     popupRedirectResolver:authSdk.browserPopupRedirectResolver,
    });
   }catch{
    this.#auth=authSdk.getAuth(existingApp);
   }
   return this.#auth;
  }catch{
   return null;
  }
 }
 attach(runtime:PrivacyRuntime){if(this.#runtime)throw new Error('CONFLICT');this.#runtime=runtime;this.syncRuntimeAccountGeneration();}
 attachController(controller:FirebaseOnlineController){if(this.#controller)throw new Error('CONFLICT');this.#controller=controller;}
 subscribe=(listener:()=>void)=>{this.#listeners.add(listener);return ()=>{this.#listeners.delete(listener);};};
 private changed(){for(const listener of this.#listeners)try{listener();}catch{/* UI cannot authorize an effect */}}
 get selection(){return this.#selection;}
 get account():ConnectedSyncAccount|null{return this.#selection&&this.selected(this.#selection)?this.#account:null;}
 get enabled(){return this.release.current();}
 private get runtime(){if(!this.#runtime)throw new Error('POLICY_DENIED');return this.#runtime;}
 private selected(s:AccountSelection){
  if(!this.release.current()||!this.accounts.current(s))return false;
  if(this.#auth!==null&&this.#auth.currentUser!==null){
   return selectedGoogleIdentity(this.#auth.currentUser)?.uid===s.uid;
  }
  return true;
 }
 private exact(effect:ScopedEffect,binding:GrantBinding){
  const intent=this.#intent;
  const releaseOk=effect.purpose==='backup-export'?this.release.backupCurrent?.()===true:
   effect.purpose==='user-transfer'&&'encoding' in effect&&effect.encoding==='derived-analytics-csv'?
    this.#derivedAnalytics!==null&&this.#derivedAnalytics.check():this.release.current();
  return !!intent&&intent.check()&&releaseOk&&canonicalEffect(intent.effect)===canonicalEffect(effect)&&
   JSON.stringify(intent.binding)===JSON.stringify(binding);
 }
 async verify(effect:ScopedEffect,binding:GrantBinding):Promise<Omit<EffectApproval,'humanConfirmed'>|null>{
  if(!this.exact(effect,binding))return null;
  return {purposeVerified:true,providerVerified:true,encryptionVerified:effect.purpose==='sync'||effect.purpose==='sync-read'||effect.purpose==='backup-export',separateOptIn:true};
 }
 readonly authority={
  verifyAccountSelection:async(request:EffectRequest,effect:ScopedEffect)=>effect.purpose==='account-select'&&this.exact(effect,request.binding),
  verifySyncControl:async(request:EffectRequest,effect:ScopedEffect)=>effect.purpose==='sync-control'&&this.exact(effect,request.binding)&&
   !!this.#selection&&this.selected(this.#selection)&&effect.uid===this.#selection.uid&&
   (effect.action!=='revoke'||!!effect.intentId&&!!(await readRevocation(this.db,this.#selection,effect.intentId))&&
    (await readRevocation(this.db,this.#selection,effect.intentId))?.tier===effect.tier),
  verifyCleanup:async(request:EffectRequest,effect:ScopedEffect)=>{
   const s=this.#selection;if(!s||effect.purpose!=='remote-cleanup'||!this.selected(s)||!this.exact(effect,request.binding))return false;
   const row=await this.db.settings.get('sync:cleanup:'+s.profileId+':'+effect.receipt);
   if(typeof row?.value!=='string')return false;
   const value=cleanupIntent.parse(JSON.parse(row.value));return value.uid===s.uid&&value.namespace===effect.namespace;
  },
  verifyTelemetry:async()=>false,
  verifySyncInspect:async(request:EffectRequest,effect:ScopedEffect)=>effect.purpose==='sync-inspect'&&this.exact(effect,request.binding)&&!!this.#selection&&
   this.selected(this.#selection)&&effect.uid===this.#selection.uid,
  verifySyncRead:async(request:EffectRequest,effect:ScopedEffect)=>effect.purpose==='sync-read'&&this.exact(effect,request.binding)&&!!this.#selection&&
   this.selected(this.#selection)&&this.accounts.enabled(this.#selection,effect.tier)&&effect.uid===this.#selection.uid,
  verifyBackupExport:async(request:EffectRequest,effect:ScopedEffect)=>this.exact(effect,request.binding)&&await this.backups.verify(request,effect),
  verifyDerivedAnalyticsExport:async(request:EffectRequest,effect:ScopedEffect)=>{
   const current=this.#derivedAnalytics;
   if(!current||!current.check()||canonicalEffect(current.effect)!==canonicalEffect(effect)||
    request.binding.sources.length!==1||JSON.stringify(request.binding.sources[0])!==JSON.stringify(current.receipt.source))return null;
   return current.receipt;
  },
  verifyCiphertext:async(request:EffectRequest,effect:ScopedEffect)=>{
   const s=this.#selection;if(!s||!this.selected(s)||effect.purpose!=='sync'||!this.exact(effect,request.binding))return false;
   const op=parseBrokerEnvelope(effect.envelope);
   if(op.tier==='NORMAL')return verifyQueuedNormalSync(this.db,this.accounts,s,request,effect,this.release.firestoreDestination,()=>this.release.current());
   return !!this.#proof&&await verifyQueuedVaultSync(this.db,this.accounts,s,request,effect,this.release.firestoreDestination,()=>this.release.current(),this.#proof);
  }
 };
 invalidateTransient():void{
  this.#intent=null;this.#derivedAnalytics=null;this.#proof=null;this.backups.clear();this.adapters.clear();this.#firestore=null;
  this.#controller?.close();
 }
 invalidate(){
  this.#intent=null;this.#derivedAnalytics=null;this.#proof=null;this.backups.clear();this.adapters.clear();this.#auth=null;this.#firestore=null;
  this.#controller?.close();
  if(this.#selection)this.accounts.clear();this.#selection=null;this.#account=null;this.changed();
 }
 async rehydrateFromFirebase(signal?:AbortSignal):Promise<boolean>{
  if(!this.release.current()||signal?.aborted||!identity.safeParse(this.profileId).success)return false;
  let persisted=this.readPersistedGoogleSession();
  if(!persisted){
   const row=await this.db.settings.get(this.googleAccountSettingsKey).catch(()=>undefined);
   if(signal?.aborted||!this.release.current())return false;
   if(row?.value!==undefined){
    persisted=parsePersistedGoogleAuthSession(row.value,this.profileId);
   }
  }
  const auth=await this.resolveExistingOnlineAuth();
  if(signal?.aborted||!this.release.current())return false;
  let firebaseUser:Awaited<ReturnType<typeof waitForPersistedGoogleUser>>=null;
  if(auth){
   const signedOutMarker=await this.db.settings.get(this.googleSignedOutSettingsKey).catch(()=>undefined);
   if(signedOutMarker?.value===true&&!persisted){
    await signOutGoogle(auth).catch(()=>{});
    await this.db.settings.delete(this.googleSignedOutSettingsKey).catch(()=>{});
    return false;
   }
   firebaseUser=await waitForPersistedGoogleUser(auth,signal);
   if(signal?.aborted||!this.release.current())return false;
  }
  const resolvedAccount:ConnectedSyncAccount|null=firebaseUser
   ?Object.freeze({
     uid:firebaseUser.identity.uid,
     email:firebaseUser.profile.email??persisted?.email??null,
     displayName:firebaseUser.profile.displayName??persisted?.displayName??null,
     photoURL:firebaseUser.profile.photoURL??persisted?.photoURL??null,
    })
   :persisted
    ?Object.freeze({
      uid:persisted.uid,
      email:persisted.email,
      displayName:persisted.displayName,
      photoURL:persisted.photoURL??null,
     })
    :null;
  if(!resolvedAccount)return false;
  const stored=this.writePersistedGoogleSession(
   resolvedAccount,
   firebaseUser?Date.now():(persisted?.updatedAt??Date.now()),
  );
  if(firebaseUser){
   void this.db.settings.put({key:this.googleAccountSettingsKey,value:JSON.stringify(stored)}).catch(()=>{});
   void this.db.settings.delete(this.googleSignedOutSettingsKey).catch(()=>{});
  }
  const ep=await readEpoch(this.db).catch(()=>this.#selection?.policyEpoch??0);
  if(signal?.aborted||!this.release.current())return false;
  const current=this.#selection;
  if(!current||current.uid!==resolvedAccount.uid||current.policyEpoch!==ep||!this.accounts.current(current)){
   const sameUid=current?.uid===resolvedAccount.uid;
   const normalEnabled=sameUid&&current?this.accounts.enabled(current,'NORMAL'):false;
   const vaultEnabled=sameUid&&current?this.accounts.enabled(current,'VAULT'):false;
   const nextSelection=this.accounts.select(
    this.profileId,
    {uid:resolvedAccount.uid,provider:'google.com',anonymous:false},
    ep,
    true,
   );
   this.#selection=nextSelection;
   this.#account=resolvedAccount;
   if(normalEnabled)this.accounts.optIn(nextSelection,'NORMAL',true,true,this.enabled);
   if(vaultEnabled)this.accounts.optIn(nextSelection,'VAULT',true,true,this.enabled);
   this.syncRuntimeAccountGeneration();
  }else{
   this.#account=resolvedAccount;
  }
  this.changed();
  return true;
 }
 async exportDerivedAnalytics(
  receipt:DerivedAnalyticsExportProof,
  approve:(review:{filename:string;csv:string;bytes:number;source:Source})=>Promise<boolean>|boolean,
  check:()=>boolean,
  signal:AbortSignal,
 ){
  if(this.#intent||this.#derivedAnalytics||signal.aborted||!check()||this.runtime.strict.state!=='ONLINE_ALLOWED'||
   this.adapters.has('analytics:csv-export')){
   return {status:'denied' as const,potentiallySent:false};
  }
  const effect=createDerivedAnalyticsExportEffect(receipt);
  const bytes=new TextEncoder().encode(effect.content).length;
  const filename='analytics-rev-'+receipt.source.revision+'.csv';
  const confirmed=await approve({filename,csv:effect.content,bytes,source:receipt.source});
  if(confirmed!==true||signal.aborted||!check()||this.runtime.strict.state!=='ONLINE_ALLOWED'){
   return {status:'cancelled' as const,potentiallySent:false};
  }
  let ctx:Parameters<PrivacyRuntime['finish']>[0]|undefined;
  let intent:Approved|undefined;
  let derived:DerivedAnalyticsIntent|undefined;
  try{
   ctx=await this.runtime.operation('export',60000,signal);
   const binding=this.runtime.binding(ctx,[receipt.source]);
   const activeCtx=ctx;
   const scopeCheck=()=>check()&&this.runtime.current(activeCtx,binding)&&this.runtime.strict.state==='ONLINE_ALLOWED';
   intent={effect,binding,check:scopeCheck};
   derived={receipt,effect,check:scopeCheck};
   let delivered=false;
   this.#intent=intent;
   this.#derivedAnalytics=derived;
   this.adapters.set('analytics:csv-export',{
    purpose:'user-transfer',
    operation:'file-export',
    encoding:'derived-analytics-csv',
    maxBytes:262144,
    begin:async(admittedEffect,ticket)=>{
     if(delivered||ticket.aborted||!scopeCheck()||admittedEffect.purpose!=='user-transfer'||
      !('encoding' in admittedEffect)||admittedEffect.encoding!=='derived-analytics-csv'||
      canonicalEffect(admittedEffect)!==canonicalEffect(effect)){
      throw new Error('POLICY_DENIED');
     }
     const blob=new Blob([admittedEffect.content],{type:'text/csv;charset=utf-8'});
     const url=URL.createObjectURL(blob);
     try{
      const anchor=document.createElement('a');
      anchor.href=url;anchor.download=filename;anchor.rel='noopener';
      anchor.style.display='none';
      if(ticket.aborted)throw new Error('CANCELLED');
      delivered=true;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      return {status:'complete' as const,receipt:admittedEffect.receiptId};
     }finally{
      const revokeDelay=(import.meta as {env?:{MODE?:string}}).env?.MODE==='test'?0:10000;
      setTimeout(()=>{if(typeof URL.revokeObjectURL==='function')URL.revokeObjectURL(url);},revokeDelay);
     }
    },
   });
   const grant=await this.runtime.approveEffect(ctx,binding,effect,262144,true);
   if(!grant)return {status:'denied' as const,potentiallySent:false};
   return await this.runtime.broker.dispatchEffect(grant,'analytics:csv-export',()=>{});
  }catch{
   return {status:'denied' as const,potentiallySent:false};
  }finally{
   if(intent&&this.#intent===intent)this.#intent=null;
   if(derived&&this.#derivedAnalytics===derived)this.#derivedAnalytics=null;
   this.adapters.delete('analytics:csv-export');
   if(ctx)this.runtime.finish(ctx);
  }
 }
 async invoke(effect:ScopedEffect,adapterId:string,binding:GrantBinding,ctx:Parameters<PrivacyRuntime['finish']>[0],check:()=>boolean){
  if(this.#intent||!check()||!this.adapters.has(adapterId))throw new Error('POLICY_DENIED');
  const intent={effect,binding,check};this.#intent=intent;
  try{
   const grant=await this.runtime.approveEffect(ctx,binding,effect,4096,true);
   if(!grant)throw new Error('POLICY_DENIED');
   let result:unknown;
   const outcome=await this.runtime.broker.dispatchEffect(grant,adapterId,value=>{result=value;});
   if(outcome.status!=='applied'||!check())throw new Error('POLICY_DENIED');
   return result;
  }finally{if(this.#intent===intent)this.#intent=null;}
 }
 async connect(confirmed:boolean,signal:AbortSignal):Promise<SelectionOutcome['status']>{
  if(!confirmed||!this.enabled||this.#selection||!this.#controller||signal.aborted)throw new Error('POLICY_DENIED');
  if(this.runtime.strict.requestedDeviceOnly===false&&this.runtime.strict.blockedReason==='FRESH_SESSION_REQUIRED'){
   this.runtime.prepareAccountGeneration(this.accounts.nextGeneration);
   if(await this.runtime.resumeOnline(true,signal)!=='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
  }else{
   await this.runtime.boot(signal);
   this.runtime.prepareAccountGeneration(this.accounts.nextGeneration);
   if(await this.runtime.allowOnline(true,signal)!=='ONLINE_ALLOWED')throw new Error('POLICY_DENIED');
  }
  let provisionalSelection:AccountSelection|null=null;
  try{
   await this.#controller.start(true,signal);
   this.#services=await prepareSessionServices();
   const ctx=await this.runtime.operation('sync',60000,signal),binding=this.runtime.binding(ctx,[]);
   let selected:SelectionOutcome|undefined;
   const check=()=>this.enabled&&this.runtime.current(ctx,binding)&&!signal.aborted;
   this.adapters.set('sync:account',{purpose:'account-select',destination:this.release.authDestination,maxBytes:4096,
    begin:async(effect,ticket)=>this.#controller!.withApp(ticket,async(app,registry)=>{
     if(!check()||ticket.aborted||!this.#services)throw new Error('POLICY_DENIED');
     this.#auth=this.#services.auth(app,registry);
     const adapter=await prepareAccountSelectionAdapter(this.#auth,registry,this.release.authDestination,outcome=>{selected=outcome;});
     return adapter.begin(effect,ticket);
    })});
   try{
    await this.invoke({purpose:'account-select',destination:this.release.authDestination,provider:'google.com'},'sync:account',binding,ctx,check);
    const result=selected as SelectionOutcome|undefined;
    if(result?.status!=='selected'){
     if(!this.#selection)this.#auth=null;
     this.invalidateTransient();
     await this.runtime.enterStrict(signal.aborted?AbortSignal.timeout(12000):signal).catch(()=>{});
     return result?.status??'unavailable';
    }
    const currentUser=this.#auth?.currentUser??null;
    const user=selectedGoogleIdentity(currentUser);
    if(!user||user.uid!==result.identity.uid||await readEpoch(this.db)!==ctx.policyEpoch||!check())throw new Error('STALE_OPERATION');
    provisionalSelection=this.accounts.select(this.profileId,user,ctx.policyEpoch,true);
    this.#selection=provisionalSelection;
    if(provisionalSelection.generation!==binding.fence.accountGeneration)throw new Error('STALE_OPERATION');
    const profile=readGoogleProfileMetadata(currentUser);
    const connectedAccount:ConnectedSyncAccount=Object.freeze({
     uid:user.uid,
     email:profile?.email??currentUser?.email??null,
     displayName:profile?.displayName??currentUser?.displayName??null,
     photoURL:profile?.photoURL??currentUser?.photoURL??null,
    });
    this.#account=connectedAccount;
    provisionalSelection=null;
    const stored=this.writePersistedGoogleSession(connectedAccount);
    void this.db.settings.put({key:this.googleAccountSettingsKey,value:JSON.stringify(stored)}).catch(()=>{});
    void this.db.settings.delete(this.googleSignedOutSettingsKey).catch(()=>{});
    this.changed();return 'selected';
   }finally{this.adapters.delete('sync:account');this.runtime.finish(ctx);}
  }catch(error){
   if(provisionalSelection&&this.#selection===provisionalSelection){
    this.accounts.clear();
    this.#selection=null;
    this.#account=null;
   }
   if(!this.#selection)this.#auth=null;
   this.invalidateTransient();
   await this.runtime.enterStrict(signal.aborted?AbortSignal.timeout(12000):signal).catch(()=>{});
   if(error instanceof Error&&['ATTESTATION_DENIED','CANCELLED','STALE_OPERATION'].includes(error.message))throw error;
   throw new Error('POLICY_DENIED');
  }
 }
 async disconnect(signal:AbortSignal){
  const old=this.#selection;
  const auth=await this.resolveExistingOnlineAuth();
  if(auth){
   await signOutGoogle(auth).catch(()=>{});
   await this.db.settings.delete(this.googleSignedOutSettingsKey).catch(()=>{});
  }else{
   await this.db.settings.put({key:this.googleSignedOutSettingsKey,value:true}).catch(()=>{});
  }
  this.clearPersistedGoogleSession();
  await this.db.settings.delete(this.googleAccountSettingsKey).catch(()=>{});
  this.invalidate();this.#controller?.close();
  await this.runtime.enterStrict(signal.aborted?AbortSignal.timeout(12000):signal);
  if(old)await withWriter(old.profileId,AbortSignal.timeout(10000),()=>this.db.transaction('rw',this.db.outbox,async()=>{
   const rows=await this.db.outbox.where('profileId').equals(old.profileId).limit(1001).toArray();
   if(rows.length>1000)throw new Error('QUOTA');
   for(const raw of rows){
    const row=rowSchema.parse(raw);
    if(parseOperation(row.wire).uid===old.uid&&['pending','uncertain'].includes(row.state))await this.db.outbox.put({...row,state:'quarantined'});
   }
  }));
 }
 private async firestore(s:AccountSelection,ticket:AbortSignal){
  if(!this.selected(s)||ticket.aborted||!this.#controller)throw new Error('POLICY_DENIED');
  if(!this.#services)this.#services=await prepareSessionServices();
  if(!this.selected(s)||ticket.aborted)throw new Error('POLICY_DENIED');
  return this.#controller.withApp(ticket,async(app,registry)=>{
   if(!this.#auth){
    this.#auth=this.#services!.auth(app,registry);
    await waitForPersistedGoogleUser(this.#auth,ticket);
    if(!this.selected(s)||ticket.aborted)throw new Error('POLICY_DENIED');
   }
   this.#firestore??=this.#services!.firestore(app,registry,true);
   return this.#firestore;
  });
 }
 async control(input:Control,confirmed:boolean,signal:AbortSignal){
  const s=this.#selection;if(!s||!confirmed||!this.selected(s)||input.uid!==s.uid||input.destination!==this.release.firestoreDestination)throw new Error('POLICY_DENIED');
  if(input.action!=='revoke'&&!this.accounts.enabled(s,input.tier))throw new Error('POLICY_DENIED');
  const ctx=await this.runtime.operation('sync',60000,signal),binding=this.runtime.binding(ctx,[]);
  const check=()=>this.selected(s)&&this.runtime.current(ctx,binding);
  this.adapters.set('sync:control',{purpose:'sync-control',destination:input.destination,maxBytes:4096,begin:async(effect,ticket)=>{
   const db=await this.firestore(s,ticket),adapter=await prepareSyncControlAdapter(db,input.destination,s.uid,control=>check()&&canonicalEffect(control)===canonicalEffect(input));
   return adapter.begin(effect,ticket);
  }});
  try{return await this.invoke(input,'sync:control',binding,ctx,check);}
  finally{this.adapters.delete('sync:control');this.runtime.finish(ctx);}
 }
 async pendingActions(){const s=this.#selection;if(!s||!this.selected(s))return [];return pendingSyncActions(this.db,s);}
 async optIn(tier:Tier,confirmed:boolean){
  const s=this.#selection;if(!s||!this.selected(s)||!confirmed)throw new Error('POLICY_DENIED');
  if((await pendingSyncActions(this.db,s)).some(a=>a.tier===tier))throw new Error('CLEANUP_PENDING');
  if(!await this.durableEpochCurrent(s))throw new Error('STALE_OPERATION');
  this.accounts.optIn(s,tier,true,true,this.enabled);this.changed();
 }
 async applyRevocation(id:string,confirmed:boolean){
  const s=this.#selection;if(!s||!confirmed||!await this.durableEpochCurrent(s))throw new Error('POLICY_DENIED');
  const intent=await readRevocation(this.db,s,id);if(!intent)throw new Error('POLICY_DENIED');
  const remote=await this.inspect(intent.tier,true,s.signal);
  if(remote.enabled){
   if(!remote.key)throw new Error('CONFLICT');
   const result=effectAcknowledgement(await this.control({purpose:'sync-control',destination:this.release.firestoreDestination,
    uid:s.uid,action:'revoke',tier:intent.tier,namespace:remote.key.namespace,keyId:remote.key.keyId,
    deviceId:remote.key.writerDeviceId,generation:remote.generation,intentId:id},true,s.signal));
   if(result.status!=='complete'||result.revision!==remote.generation+1)return 'pending' as const;
  }
  const verified=await this.inspect(intent.tier,true,s.signal);if(verified.enabled)return 'pending' as const;
  return withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',this.db.settings,async()=>{
   if(!await this.durableEpochCurrent(s)||(await this.db.settings.get(intent.key))?.value!==intent.raw)throw new Error('STALE_OPERATION');
   await this.db.settings.put({key:'sync:revokeAck:'+s.profileId+':'+id,value:true});
   await this.db.settings.delete(intent.key);return 'complete' as const;
  }));
 }
 async inspect(tier:Tier,confirmed:boolean,signal:AbortSignal):Promise<TierInspection>{
  const s=this.#selection;if(!s||!confirmed||!this.selected(s))throw new Error('POLICY_DENIED');
  const ctx=await this.runtime.operation('sync',30000,signal),binding=this.runtime.binding(ctx,[]);
  const effect:SyncInspect={purpose:'sync-inspect',destination:this.release.firestoreDestination,uid:s.uid,tier};
  const check=()=>this.selected(s)&&this.runtime.current(ctx,binding);
  let state:TierInspection|undefined;
  this.adapters.set('sync:inspect',{purpose:'sync-inspect',destination:effect.destination,maxBytes:4096,begin:async(value,ticket)=>{
   const db=await this.firestore(s,ticket);
   return (await prepareInspectAdapter(db,effect,check,result=>{state=result;})).begin(value,ticket);
  }});
  try{await this.invoke(effect,'sync:inspect',binding,ctx,check);if(!state||!check())throw new Error('STALE_OPERATION');return state;}
  finally{this.adapters.delete('sync:inspect');this.runtime.finish(ctx);}
 }
 async hasNormalKey():Promise<boolean>{
  const s=this.#selection;if(!s||!this.selected(s))return false;
  return this.keys.has(s);
 }
 async setupNormal(confirmed:boolean,retain:(material:{secret:string;namespace:string;keyId:string;envelope:KeyEnvelope})=>Promise<boolean>){
  const s=this.#selection;if(!s||!confirmed||!this.selected(s))throw new Error('POLICY_DENIED');
  if(await this.keys.has(s))throw new Error('ALREADY_CONFIGURED');
  const remote=await this.inspect('NORMAL',true,s.signal);
  if(remote.key)throw new Error('RECOVERY_REQUIRED');
  const material=await this.keys.setup(s,true,retain);
  const access=await this.unlockNormal(material.secret);
  await this.enrollWriter('NORMAL',access,true);
  return material;
 }
 async unlockNormal(secret:string){
  const s=this.#selection;if(!s||!this.selected(s))throw new Error('POLICY_DENIED');
  return this.keys.unlock(s,secret);
 }
 private async deviceId(s:AccountSelection,tier:Tier){
  return withWriter(s.profileId,s.signal,()=>this.db.transaction('rw',this.db.settings,async()=>{
   if(!this.selected(s)||await readEpoch(this.db)!==s.policyEpoch||(await this.db.settings.get(DEVICE_ONLY))?.value!==false)throw new Error('STALE_OPERATION');
   const key='sync:device:'+s.profileId+':'+s.uid+':'+tier,existing=await this.db.settings.get(key);
   if(existing)return identity.parse(existing.value);
   const value=crypto.randomUUID();await this.db.settings.add({key,value});return value;
  }));
 }
 /** Establish or reopen exactly the local key's remote writer binding. Never replace another device's key. */
 async enrollWriter(tier:Tier,access:SyncEncryptionAccess,confirmed:boolean,reviewed?:SyncOperation){
  const s=this.#selection;if(!s||!confirmed||!this.selected(s)||!this.accounts.enabled(s,tier)||
   access.profileId!==s.profileId||access.policyEpoch!==s.policyEpoch||!access.current())throw new Error('POLICY_DENIED');
  const deviceId=await this.deviceId(s,tier),remote=await this.inspect(tier,true,s.signal);
  if(remote.key&&(remote.key.namespace!==access.namespace||remote.key.keyId!==access.keyId||remote.key.writerDeviceId!==deviceId))
   throw new Error('RECOVERY_REQUIRED');
  const base={purpose:'sync-control' as const,destination:this.release.firestoreDestination,uid:s.uid,tier,
   namespace:access.namespace,keyId:access.keyId,deviceId};
  const check=()=>this.selected(s)&&access.current()&&!access.signal.aborted;
  let generation=remote.generation;
  if(!generation){
   if(!check())throw new Error('STALE_OPERATION');
   const result=effectAcknowledgement(await this.control({...base,action:'initialize',generation:0},true,s.signal));
   generation=revision.parse(result.revision);
  }
  if(!remote.key||!remote.enabled){
   if(!check())throw new Error('STALE_OPERATION');
   const result=effectAcknowledgement(await this.control({...base,action:'provision',generation},true,s.signal));
   if(result.status!=='complete')throw new Error('RECOVERY_REQUIRED');
   generation=revision.parse(result.revision);
  }
  if(!check())throw new Error('STALE_OPERATION');
  await reconcileWriterGeneration(this.db,s,{tier,namespace:access.namespace,keyId:access.keyId,deviceId,generation},
   after=>this.readRemote({tier,namespace:access.namespace,keyId:access.keyId,generation,after,recordId:null,conflictId:null},true,access.signal),check,reviewed);
  if(!check())throw new Error('STALE_OPERATION');
  const result=effectAcknowledgement(await this.control({...base,action:'enroll',generation},true,s.signal));
  if(result.status!=='complete'||result.revision!==generation||!check())throw new Error('STALE_OPERATION');
  return {deviceId,generation,namespace:access.namespace,keyId:access.keyId};
 }
 async makeHeader(tier:Tier,access:SyncEncryptionAccess,id:string,localRevision:number,confirmed:boolean):Promise<SyncHeader>{
  const s=this.#selection;if(!s||!confirmed||!this.selected(s)||!this.accounts.enabled(s,tier)||!access.current())throw new Error('POLICY_DENIED');
  const binding=await this.enrollWriter(tier,access,true);
  const rows=await this.db.outbox.where('profileId').equals(s.profileId).limit(1001).toArray();
  if(rows.length>1000)throw new Error('QUOTA');
  let baseRevision:string|null=null,baseLocal=0;
  for(const raw of rows){
   const row=rowSchema.parse(raw),op=parseOperation(row.wire);
   if(op.uid!==s.uid||op.namespace!==binding.namespace||op.tier!==tier||op.recordId!==id)continue;
   if(row.state==='uncertain'||row.state==='conflict'||row.state==='pending')throw new Error('CONFLICT');
   if(row.state==='confirmed'&&op.localRevision>baseLocal){baseLocal=op.localRevision;baseRevision=op.targetRevision;}
  }
  if(!access.current()||!await this.durableEpochCurrent(s))throw new Error('STALE_OPERATION');
  return {version:1,operationId:crypto.randomUUID(),uid:s.uid,namespace:binding.namespace,tier,
   deviceId:binding.deviceId,generation:binding.generation,policyEpoch:s.policyEpoch+1,recordId:identity.parse(id),
   localRevision:revision.parse(localRevision),baseRevision,targetRevision:crypto.randomUUID(),tombstone:false};
 }
 async prepareNormal(value:NormalRecord,secret:string,confirmed:boolean){
  const access=await this.unlockNormal(secret),s=this.#selection;
  if(!s||!confirmed||value.metadata.profileId!==s.profileId)throw new Error('POLICY_DENIED');
  const header=await this.makeHeader('NORMAL',access,value.metadata.id,value.metadata.revision,true);
  const prepared=await prepareNormalSync(this.keys.keys,access,header,value);
  return {prepared,current:()=>this.selected(s)&&this.accounts.enabled(s,'NORMAL')&&access.current()};
 }
 async conflictTarget(id:string){
  const s=this.#selection;if(!s||!await this.durableEpochCurrent(s))throw new Error('POLICY_DENIED');
  const row=await readQueued(this.db,s.profileId,id);
  if(!row||row.state!=='conflict')throw new Error('CONFLICT');
  const op=parseOperation(row.wire);
  if(op.uid!==s.uid||!this.accounts.enabled(s,op.tier))throw new Error('POLICY_DENIED');
  return {recordId:op.recordId,tier:op.tier,revision:op.localRevision};
 }
 async prepareConflict(id:string,local:NormalRecord|VaultRecord,access:SyncEncryptionAccess,review:ReviewConflict){
  const s=this.#selection;
  if(!s||!await this.durableEpochCurrent(s)||access.policyEpoch!==s.policyEpoch||access.profileId!==s.profileId)throw new Error('POLICY_DENIED');
  const row=await readQueued(this.db,s.profileId,id);
  if(!row||row.state!=='conflict')throw new Error('CONFLICT');
  const op=parseOperation(row.wire),current=()=>this.selected(s)&&this.accounts.enabled(s,op.tier)&&access.current()&&!access.signal.aborted;
  if(!current()||op.uid!==s.uid||op.recordId!==local.metadata.id||op.localRevision!==local.metadata.revision||
   op.namespace!==access.namespace||op.sealed.identity.keyId!==access.keyId)throw new Error('POLICY_DENIED');
  const remote=await this.inspect(op.tier,true,access.signal);
  if(!remote.enabled||!remote.key||remote.key.namespace!==op.namespace||remote.key.keyId!==access.keyId||
   remote.key.writerDeviceId!==op.deviceId)throw new Error('RECOVERY_REQUIRED');
  const input={tier:op.tier,namespace:op.namespace,keyId:access.keyId,generation:remote.generation,after:null,recordId:op.recordId};
  const canonical=await this.readRemote({...input,conflictId:null},true,access.signal);
  const sibling=await this.readRemote({...input,conflictId:op.operationId},true,access.signal);
  if(!current()||canonical.operations.length!==1||sibling.operations.length!==1)throw new Error('CONFLICT');
  const head=canonical.operations[0]!,other=sibling.operations[0]!;
  const value=await reviewConflict(local,op,head,other,{...access,signal:AbortSignal.any([access.signal,s.signal]),current},review);
  if(!current()||!await this.durableEpochCurrent(s))throw new Error('STALE_OPERATION');
  const binding=await this.enrollWriter(op.tier,access,true,head);
  if(binding.generation!==remote.generation||binding.deviceId!==op.deviceId||!current())throw new Error('CONFLICT');
  const header:SyncHeader={...syncHeader.parse(Object.fromEntries(Object.entries(op).filter(([k])=>k!=='sealed'))),
   operationId:crypto.randomUUID(),generation:binding.generation,policyEpoch:s.policyEpoch+1,
   localRevision:value.metadata.revision,baseRevision:head.targetRevision,targetRevision:crypto.randomUUID(),tombstone:false};
  return {value,header,current};
 }
 async queueStatus(){
  const s=this.#selection;
  if(!s||!this.selected(s))return [];
  const rows=await this.db.outbox.where('profileId').equals(s.profileId).limit(1001).toArray();
  if(rows.length>1000)throw new Error('QUOTA');
  return rows.flatMap(raw=>{
   const row=rowSchema.parse(raw),op=parseOperation(row.wire);
   if(op.uid!==s.uid)return [];
   return [{id:row.id,recordId:op.recordId,tier:op.tier,revision:op.localRevision,state:row.state,
    needsReview:row.reviewEpoch!==s.policyEpoch,attempts:row.attempts,retryAt:row.retryAt??0}];
  });
 }
 async dispatchQueued(id:string,confirmed:boolean,secret:string,
  proveVault:(wire:string,current:()=>boolean)=>Promise<VaultQueueProof>){
  const s=this.#selection;
  if(this.#queueBusy||!s||!confirmed||!this.selected(s))throw new Error('POLICY_DENIED');
  this.#queueBusy=true;
  try{
   const row=await readQueued(this.db,s.profileId,id);
   if(!row)throw new Error('CONFLICT');
   const op=parseOperation(row.wire),current=()=>this.selected(s)&&this.accounts.enabled(s,op.tier)&&
    this.runtime.strict.state==='ONLINE_ALLOWED';
   if(op.uid!==s.uid||!current()||!await this.durableEpochCurrent(s)||
    !['pending','uncertain'].includes(row.state))throw new Error('POLICY_DENIED');
   const remote=await this.inspect(op.tier,true,s.signal),next=reviewQueueRow(row,s,remote);
   let proof:VaultQueueProof|undefined,source:Source;
   if(op.tier==='NORMAL'){
    const access=await this.unlockNormal(secret);
    await commitQueueReview(this.db,s,row,remote,await verifyNormalQueue(next,access),current);
    const record=await this.db.normalRecords.get([s.profileId,op.recordId]);
    if(!record||record.value.metadata.revision!==op.localRevision)throw new Error('CONFLICT');
    source={id:op.recordId,profileId:s.profileId,revision:op.localRevision,policyVersion:record.value.metadata.policy.version};
   }else{
    proof=await proveVault(reviewedWire(next,s.policyEpoch),current);
    await commitQueueReview(this.db,s,row,remote,{tier:'VAULT',proof},current);
    this.runtime.prepareUnlockGeneration(proof.unlockGeneration);
    source={id:op.recordId,profileId:s.profileId,revision:op.localRevision,policyVersion:proof.policyVersion};
   }
   await this.registerSyncAdapters(s,proof);
   return await this.engine().dispatch(s,id,source,true,row.state==='uncertain');
  }finally{
   this.#proof=null;this.adapters.delete('sync:write');this.adapters.delete('sync:receipt');this.#queueBusy=false;
  }
 }
 async registerSyncAdapters(s:AccountSelection,proof?:VaultQueueProof){
  if(!this.selected(s))throw new Error('POLICY_DENIED');
  this.#proof=proof??null;
  for(const receipt of [false,true]){
   this.adapters.set(receipt?'sync:receipt':'sync:write',{purpose:'sync',destination:this.release.firestoreDestination,maxBytes:180000,
    begin:async(effect,ticket)=>{
     const db=await this.firestore(s,ticket),factory=receipt?prepareReceiptAdapter:prepareSyncAdapter;
     return (await factory(db,this.release.firestoreDestination,s.uid,op=>this.selected(s)&&this.accounts.enabled(s,op.tier)&&op.policyEpoch===s.policyEpoch)).begin(effect,ticket);
    }});
  }
  this.adapters.set('sync:cleanup',{purpose:'remote-cleanup',destination:this.release.firestoreDestination,maxBytes:4096,begin:async(effect,ticket)=>{
   const db=await this.firestore(s,ticket);
   return (await prepareCleanupAdapter(db,this.release.firestoreDestination,s.uid,id=>this.engine().resolveCleanup(s,id),()=>this.selected(s))).begin(effect,ticket);
  }});
 }
 engine(){return new SyncEngine(this.db,this.runtime,this.accounts,this.release.firestoreDestination,'sync:write','sync:receipt',()=>this.release.current(),(effect,binding)=>{
  const s=this.#selection;
  if(this.#intent||!s||!this.selected(s)||binding.fence.accountGeneration!==s.generation)throw new Error('POLICY_DENIED');
  const intent={effect,binding,check:()=>this.selected(s)&&this.runtime.strict.state==='ONLINE_ALLOWED'};
  this.#intent=intent;return ()=>{if(this.#intent===intent)this.#intent=null;};
 });}
 async exportBackup(ids:readonly BackupSelection[],password:string,options:{tier:'NORMAL';namespace:string;includeHistory?:boolean}|{tier:'VAULT';session:VaultSession;includeSecrets:boolean;includeHistory:boolean},confirmed:boolean,signal:AbortSignal){
  if(!confirmed||!this.release.backupCurrent?.()||this.runtime.strict.state!=='ONLINE_ALLOWED'||signal.aborted)throw new Error('POLICY_DENIED');
  const ctx=await this.runtime.operation('export',115000,signal),binding=this.runtime.binding(ctx,[]);
  try{
   const access=options.tier==='VAULT'?await options.session.access():null;
   const check=()=>this.release.backupCurrent?.()===true&&this.runtime.current(ctx,binding)&&
    this.runtime.strict.state==='ONLINE_ALLOWED'&&(options.tier==='NORMAL'||!!access&&options.session.isCurrent(access));
   const authority:BackupAuthority={current:check,scope:()=>({strict:this.runtime.strict.state,vaultUnlocked:!!access,
    chatLocalOnly:true,humanConfirmed:confirmed,publicReviewed:false,capabilityVerified:this.release.backupCurrent?.()===true,
    ciphertextVerified:true,ciphertextOptIn:true})};
   const effect=await this.backups.prepare(ctx,ids,password,authority,options);
   this.adapters.set('backup:export',this.backups.adapter());
   await this.invoke(effect,'backup:export',binding,ctx,check);
  }finally{this.backups.clear();this.adapters.delete('backup:export');this.runtime.finish(ctx);}
 }
 async readRemote(input:Omit<SyncRead,'purpose'|'destination'|'uid'>,confirmed:boolean,signal:AbortSignal):Promise<RemotePage>{
  const s=this.#selection;
  if(!s||!confirmed||!this.selected(s)||!this.accounts.enabled(s,input.tier))throw new Error('POLICY_DENIED');
  const ctx=await this.runtime.operation('sync',60000,signal),binding=this.runtime.binding(ctx,[]);
  const effect:SyncRead={purpose:'sync-read',destination:this.release.firestoreDestination,uid:s.uid,...input};
  const check=()=>this.selected(s)&&this.accounts.enabled(s,input.tier)&&this.runtime.current(ctx,binding);
  let page:RemotePage|undefined;
  this.adapters.set('sync:read',{purpose:'sync-read',destination:effect.destination,maxBytes:4096,begin:async(value,ticket)=>{
   const db=await this.firestore(s,ticket);
   return (await prepareReadAdapter(db,effect,check,result=>{page=result;})).begin(value,ticket);
  }});
  try{await this.invoke(effect,'sync:read',binding,ctx,check);if(!page||!check())throw new Error('STALE_OPERATION');return page;}
  finally{this.adapters.delete('sync:read');this.runtime.finish(ctx);}
 }
 async recoverRemote(tier:Tier,envelope:unknown,password:string,after:string|null,confirmed:boolean,signal:AbortSignal):Promise<RecoveryBatch>{
  const s=this.#selection;
  if(!s||!confirmed||!this.selected(s)||!this.accounts.enabled(s,tier))throw new Error('POLICY_DENIED');
  const remote=await this.inspect(tier,true,signal);
  if(!remote.enabled||!remote.key)throw new Error('RECOVERY_REQUIRED');
  if(after!==null)throw new Error('INVALID_INPUT');
  const key=remote.key,current=()=>this.selected(s)&&this.accounts.enabled(s,tier)&&!signal.aborted;
  const read=(cursor:string|null)=>this.readRemote({tier,namespace:key.namespace,keyId:key.keyId,generation:remote.generation,
   after:cursor,recordId:null,conflictId:null},true,signal);
  const page=await confirmRecoverySnapshot(read,current);
  const batch=await recoverPage(s,key,tier,envelope,password,page,current);
  if(!await this.durableEpochCurrent(s))throw new Error('STALE_OPERATION');
  return batch;
 }
 async cleanup(id:string,confirmed:boolean){
  const s=this.#selection;if(!s||!confirmed||!this.selected(s))throw new Error('POLICY_DENIED');
  const engine=this.engine(),intent=await engine.resolveCleanup(s,id);
  if(!intent)throw new Error('POLICY_DENIED');
  await this.registerSyncAdapters(s);
  // The engine creates its own context. A separate exact-intent admission is provided below.
  return engine.cleanupRemote(s,id,'sync:cleanup',confirmed);
 }
 async durableEpochCurrent(s:AccountSelection){return this.selected(s)&&await readEpoch(this.db)===s.policyEpoch&&(await this.db.settings.get(DEVICE_ONLY))?.value===false;}
}
