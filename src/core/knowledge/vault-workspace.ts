import type {ReviewConflict} from '../sync/conflict-review';
import {vaultRecord} from '../crypto/vault-repository';
import type {BackupSelection} from '../storage/backup-export';
import {restoreRemoteVault} from '../sync/recovery-read';
import type {RecoveryBatch} from '../sync/recovery-read';
import type {SyncSessionHost} from '../sync/session-host';
import {restoreVaultBackup} from '../storage/restore-vault';
import {identity,revision} from '../contracts/domain';
import {createOperation} from '../contracts/runtime';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {readEpoch} from '../storage/transactions';
import {withWriter} from '../storage/writer-lock';
import {VaultSession} from '../crypto/vault-session';
import {VaultLockCoordinator} from '../crypto/lock-coordinator';
import {VaultTransition} from '../crypto/vault-transition';
import {reverseVaultRecord} from '../crypto/vault-reverse';
import type {CommittedTransition} from './policy-transition';
import {VaultRepository,openPackage} from '../crypto/vault-repository';
import {cloudIntentSchema} from './cloud-drafts';
import {threadSchema} from '../storage/schema';
import {prepareVaultSync,openSyncOperation} from '../sync/sync-crypto';
import type {SyncHeader} from '../sync/sync-envelope';
import {parseOperation,syncHeader} from '../sync/sync-envelope';
import type {VaultQueueProof} from '../sync/authority';
import type {UnlockedVaultRagItem,VaultRecord} from '../crypto/vault-repository';

export type {UnlockedVaultRagItem};
export type VaultView=Readonly<{configured:boolean;unlocked:boolean;pending:boolean;generation:number}>;
/** Local-only UI facade. The key and raw storage are never exposed to React. */
export class VaultWorkspace{
 #session:VaultSession;
 #lock:VaultLockCoordinator;
 #repo:VaultRepository;
 #transition:VaultTransition;
 #active=new Set<OperationContext>();
 #starting=0;
 #listeners=new Set<()=>void>();
 #view:VaultView;
 #closed=false;
 #suppressPublish=false;
 private constructor(private readonly db:KnowledgeDb,profileId:string,namespace:string,configured:boolean){
  this.#view=Object.freeze({configured,unlocked:false,pending:false,generation:0});
  this.#session=new VaultSession(db,profileId,namespace,()=>this.publish());
  this.#lock=new VaultLockCoordinator(db,this.#session,{clear:()=>this.#active.clear()});
  this.#repo=new VaultRepository(db,this.#session,this.current);
  this.#transition=new VaultTransition(db,this.#session,this.current);
 }
 static async open(db:KnowledgeDb,profileId:string,signal:AbortSignal){
  const namespace=await withWriter(profileId,signal,()=>db.transaction('rw',[db.settings,db.vaultEnvelopes,db.keyEnvelopes],async()=>{
   const key='profile:'+identity.parse(profileId)+':vaultNamespace',row=await db.settings.get(key);
   if(row){
    const namespace=identity.parse(row.value);
    if(!await db.keyEnvelopes.get([profileId,namespace])&&await db.vaultEnvelopes.where('profileId').equals(profileId).count())throw new Error('STORAGE_UNAVAILABLE');
    return namespace;
   }
   if(await db.vaultEnvelopes.where('profileId').equals(profileId).count())throw new Error('STORAGE_UNAVAILABLE');
   const value=crypto.randomUUID();await db.settings.add({key,value});return value;
  }));
  if(signal.aborted)throw new Error('CANCELLED');
  const configured=!!await db.keyEnvelopes.get([profileId,namespace]);
  if(signal.aborted)throw new Error('CANCELLED');
  return new VaultWorkspace(db,profileId,namespace,configured);
 }
 private publish(){
  if(!this.#session.unlocked)this.#active.clear();
  this.#view=Object.freeze({...this.#view,unlocked:!this.#closed&&this.#session.unlocked,pending:this.#session.locking,generation:this.#view.generation+1});
  if(this.#suppressPublish)return;
  for(const fn of this.#listeners)fn();
 }
 subscribe=(fn:()=>void)=>{this.#listeners.add(fn);return ()=>{this.#listeners.delete(fn);};};
 snapshot=()=>this.#view;
 get busy(){return this.#starting>0||this.#active.size>0||this.#session.locking; }
 async unlock(password:string,setup:boolean){
  if(this.#closed)throw new Error('CANCELLED');
  this.#starting++;
  this.#suppressPublish=true;
  try{await this.#session.unlock(password,setup);}
  finally{
   this.#suppressPublish=false;
   try{if(!this.#closed){
    const configured=!!await this.db.keyEnvelopes.get([this.#session.profileId,this.#session.namespace]);
    if(!this.#closed)this.#view=Object.freeze({...this.#view,configured});
   }}finally{
    this.#starting--;
    if(!this.#closed)this.publish();
   }
  }
 }
 lock(){return this.#lock.lock();}
 async changePassword(oldPassword:string,next:string){
  const access=await this.#session.access();
  try{await this.#session.keys.changePassword(access.profileId,access.namespace,oldPassword,next,access.policyEpoch,access.signal);}
  finally{await this.#lock.lock();}
 }
 private current=(ctx:OperationContext)=>!this.#closed&&this.#active.has(ctx);
 private async run<T>(purpose:'capture'|'retrieve'|'mutate',work:(ctx:OperationContext)=>Promise<T>,invalidates=false){
  if(this.#closed)throw new Error('CANCELLED');
  this.#starting++;
  let ctx:OperationContext|undefined;
  try{
   const access=await this.#session.access();
   if(this.#closed||!this.#session.isCurrent(access))throw new Error('STALE_OPERATION');
   ctx=createOperation({operationId:crypto.randomUUID(),profileId:access.profileId,policyEpoch:access.policyEpoch,
    configVersion:1,capabilityVersion:1,purpose},90000,access.signal);
   this.#active.add(ctx);
   const result=await work(ctx);
   if(!invalidates&&(!this.#active.has(ctx)||await readEpoch(this.db)!==ctx.policyEpoch||!this.#session.isCurrent(access)))throw new Error('STALE_OPERATION');
   return result;
  }finally{if(ctx)this.#active.delete(ctx);this.#starting--;}
 }
 async exportBackup(host:SyncSessionHost,ids:readonly BackupSelection[],password:string,includeSecrets:boolean,includeHistory:boolean,confirmed:boolean,signal:AbortSignal){
  const access=await this.#session.access();
  return host.exportBackup(ids,password,{tier:'VAULT',session:this.#session,includeSecrets,includeHistory},confirmed,AbortSignal.any([signal,access.signal]));
 }
 async restoreBackup(file:File,password:string,namespace:string,sourcePassword:string,
  approve:(count:number,conflicts:number)=>Promise<boolean>,verified:()=>boolean){
  if(!verified())throw new Error('POLICY_DENIED');
  const result=await this.run('mutate',ctx=>restoreVaultBackup(this.db,ctx,this.#session,file,password,namespace,sourcePassword,{
   current:context=>this.current(context)&&verified(),approve:(_context,count,conflicts)=>approve(count,conflicts)
  }),true);
  this.publish();return result;
 }
 async recoverRemote(batch:RecoveryBatch,approve:(records:number,tombstones:number,conflicts:number)=>Promise<boolean>,current:()=>boolean){
  return this.run('mutate',ctx=>restoreRemoteVault(this.db,ctx,this.#session,batch,approve,()=>this.current(ctx)&&current()),true);
 }
 async stageSync(host:SyncSessionHost,id:string,expected:number,confirmed:boolean){
  if(!confirmed)throw new Error('POLICY_DENIED');
  return this.run('mutate',async ctx=>{
   const access=await this.#session.access(),row=await this.db.vaultEnvelopes.get([ctx.profileId,id]);
   if(!row||row.revision!==expected||row.envelopeVersion!==1)throw new Error('CONFLICT');
   const {value}=await openPackage(access,id,expected,row.ciphertext);
   const selection=host.selection,authorize=()=>!!selection&&host.accounts.enabled(selection,'VAULT')&&host.enabled&&this.#session.isCurrent(access);
   if(!authorize()||value.metadata.kind==='secret'||value.metadata.lineage.length)throw new Error('POLICY_DENIED');
   const candidate={...value,metadata:{...value.metadata,revision:revision.parse(expected+1),updatedAt:new Date().toISOString(),
    policy:{storage:'VAULT' as const,egress:'CIPHERTEXT_ONLY' as const,sync:'CIPHERTEXT_OPT_IN' as const,version:revision.parse(value.metadata.policy.version+1)}}};
   const syncAccess={...access,current:authorize},header=await host.makeHeader('VAULT',syncAccess,id,candidate.metadata.revision,true);
   const prepared=await prepareVaultSync(this.#session.keys,syncAccess,header,candidate);
   return this.#repo.saveWithSync(ctx,id,expected,candidate,prepared,()=>authorize());
  },true);
 }
 async resolveSyncConflict(host:SyncSessionHost,operationId:string,id:string,expected:number,review:ReviewConflict){
  return this.run('mutate',async ctx=>{
   const access=await this.#session.access(),row=await this.db.vaultEnvelopes.get([ctx.profileId,id]);
   if(!row||row.revision!==expected||row.envelopeVersion!==1)throw new Error('CONFLICT');
   const {value:before}=await openPackage(access,id,expected,row.ciphertext);
   const resolution=await host.prepareConflict(operationId,before,{...access,current:()=>this.#session.isCurrent(access)},review);
   const value=vaultRecord.parse(resolution.value);
   const prepared=await prepareVaultSync(this.#session.keys,{...access,current:resolution.current},resolution.header,value,operationId);
   return this.#repo.saveWithSync(ctx,id,expected,value,prepared,()=>resolution.current());
  },true);
 }
 async saveSyncRevision(value:VaultRecord,header:SyncHeader,authorize:()=>boolean){
  if(!authorize())throw new Error('POLICY_DENIED');
  return this.run('mutate',async ctx=>{
   const access=await this.#session.access();
   const candidate=value;
   const prepared=await prepareVaultSync(this.#session.keys,{...access,current:()=>this.#session.isCurrent(access)&&authorize()},header,candidate);
   return this.#repo.saveWithSync(ctx,value.metadata.id,value.metadata.revision-1,candidate,prepared,()=>authorize());
  },true);
 }
 async proveSync(wire:string,authorize:()=>boolean):Promise<VaultQueueProof>{
  if(!authorize())throw new Error('POLICY_DENIED');
  const access=await this.#session.access(),op=parseOperation(wire);
  if(op.tier!=='VAULT'||op.tombstone||op.namespace!==access.namespace||op.policyEpoch!==access.policyEpoch||
   op.sealed.identity.keyId!==access.keyId)throw new Error('POLICY_DENIED');
  const row=await this.db.vaultEnvelopes.get([access.profileId,op.recordId]);
  if(!row||row.revision!==op.localRevision||row.envelopeVersion!==1)throw new Error('CONFLICT');
  const {value}=await openPackage(access,op.recordId,row.revision,row.ciphertext);
  if(value.metadata.kind==='secret'||value.metadata.lineage.length||value.metadata.policy.egress!=='CIPHERTEXT_ONLY'||
   value.metadata.policy.sync!=='CIPHERTEXT_OPT_IN')throw new Error('POLICY_DENIED');
  const header=syncHeader.parse(Object.fromEntries(Object.entries(op).filter(([k])=>k!=='sealed')));
  const bytes=await openSyncOperation(access.key,header,access.keyId,op,access.signal);
  try{if(new TextDecoder('utf-8',{fatal:true}).decode(bytes)!==JSON.stringify(value))throw new Error('CONFLICT');}
  finally{bytes.fill(0);}
  await this.#session.assertCurrent(access);
  if(!authorize())throw new Error('POLICY_DENIED');
  return Object.freeze({wire,profileId:access.profileId,recordId:op.recordId,revision:op.localRevision,
   policyVersion:value.metadata.policy.version,unlockGeneration:access.generation,policyEpoch:access.policyEpoch,
   ciphertext:new Uint8Array(row.ciphertext),current:()=>authorize()&&this.#session.isCurrent(access)});
 }
 async moveToVault(id:string,rev:number,confirmed:boolean,releaseVerified:()=>boolean){
  if(!releaseVerified())throw new Error('POLICY_DENIED');
  return this.run('mutate',ctx=>this.#transition.fence(ctx,id,rev,confirmed),true);
 }
 async moveToNormal(id:string,rev:number,confirmed:boolean,releaseVerified:()=>boolean){
  if(!releaseVerified())throw new Error('POLICY_DENIED');
  return this.run('mutate',ctx=>reverseVaultRecord(this.db,ctx,this.#session,id,rev,confirmed,this.current),true);
 }
 async resumeMoves(releaseVerified:()=>boolean,finish:(handoff:CommittedTransition)=>Promise<'cleaned'|'pending'>){
  if(!releaseVerified())throw new Error('POLICY_DENIED');
  const pending=await this.db.mutationJournal.where('profileId').equals(this.#session.profileId)
   .filter(j=>j.kind==='transition'&&j.state!=='CLEANED').limit(32).toArray();
  let remaining=0;
  for(const j of pending){
   if((await this.db.mutationJournal.get([this.#session.profileId,j.operationId]))?.state==='CLEANED')continue;
   if(!releaseVerified())throw new Error('POLICY_DENIED');
   try{
    const handoff=await this.run('mutate',async ctx=>{
     const normal=await this.db.normalRecords.get([ctx.profileId,j.id]);
     if(j.state==='COMMITTED'&&normal?.value.metadata.state==='active'&&normal.value.metadata.revision===j.revision)
      return {profileId:ctx.profileId,operationId:j.operationId,id:j.id,revision:j.revision,policyEpoch:ctx.policyEpoch,
       state:'COMMITTED' as const,targetStorage:'NORMAL' as const};
     return this.#transition.resume(ctx,j.operationId);
    });
    if(await finish(handoff)!=='cleaned')remaining++;
   }catch{remaining++;}
  }
  remaining=await this.db.mutationJournal.where('profileId').equals(this.#session.profileId).filter(j=>j.kind==='transition'&&j.state!=='CLEANED').count();
  return {remaining};
 }
 list(backupOnly=false){return this.run('retrieve',ctx=>this.#repo.list(ctx,backupOnly));}
 /** Returns decrypted Vault items in memory for Local AI RAG only while unlocked; never writes plaintext to disk. */
 async readUnlockedForLocalAI(signal?:AbortSignal):Promise<readonly UnlockedVaultRagItem[]>{
  if(!this.#view.unlocked||this.#view.pending||this.#closed||signal?.aborted)return [];
  const items=await this.run('retrieve',ctx=>this.#repo.listUnlockedForLocalAI(ctx));
  if(signal?.aborted||!this.#view.unlocked||this.#view.pending||this.#closed)return [];
  return items;
 }
 reveal(id:string,confirmed:boolean){return this.run('retrieve',ctx=>this.#repo.read(ctx,id,'manual',confirmed));}
 capture(kind:'note'|'chat'|'secret',title:string,text:string){
  return this.run('capture',ctx=>{
   const now=new Date().toISOString(),id=crypto.randomUUID();
   const fields=kind==='chat'?{text,turns:text?[{id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),
    role:'user',text,status:'complete',evidence:[]}]:[]}:{text};
   return this.#repo.create(ctx,{metadata:{schemaVersion:1,id,profileId:ctx.profileId,revision:1,kind,
    policy:{storage:'VAULT',egress:'NEVER',sync:'NEVER',version:1},createdAt:now,updatedAt:now,state:'active',lineage:[],origin:'captured'},
    payload:{title,tags:[],capturedAt:now,mime:null,hash:null,fields}},true);
  });
 }
 replace(value:VaultRecord,title:string,text:string){
  if(!['note','secret'].includes(value.metadata.kind))throw new Error('POLICY_DENIED');
  return this.run('mutate',ctx=>this.#repo.replace(ctx,value.metadata.id,value.metadata.revision,
   {...value,metadata:{...value.metadata,revision:revision.parse(value.metadata.revision+1),updatedAt:new Date().toISOString()},
    payload:{...value.payload,title,fields:{text}}},true),true);
 }
 async deferCloudReview(value:VaultRecord,selectedTurns:readonly string[]){
  if(value.metadata.kind!=='chat'||value.metadata.policy.egress!=='NEVER'||value.metadata.policy.sync!=='NEVER')throw new Error('POLICY_DENIED');
  const turns=threadSchema.parse(value.payload.fields).turns;
  if(selectedTurns.some(id=>!turns.some(turn=>turn.id===id)))throw new Error('STALE_OPERATION');
  const intent=cloudIntentSchema.parse({version:1,intent:'review-cloud',mode:'sanitize-cloud',tier:'VAULT',selectedTurns});
  return this.run('mutate',ctx=>this.#repo.replace(ctx,value.metadata.id,value.metadata.revision,
   {...value,metadata:{...value.metadata,revision:revision.parse(value.metadata.revision+1),updatedAt:new Date().toISOString()}},true,intent),true);
 }
 loadCloudReview(id:string,expected:number){return this.run('retrieve',ctx=>this.#repo.readCloudIntent(ctx,id,expected));}
 appendChat(value:VaultRecord,text:string){
  if(value.metadata.kind!=='chat'||!text.trim())throw new Error('INVALID_INPUT');
  const previous=threadSchema.parse(value.payload.fields).turns, parent=previous.at(-1);
  const turns=[...previous,{id:crypto.randomUUID(),parentId:parent?.id??null,branchId:parent?.branchId??crypto.randomUUID(),
   role:'user',text,status:'complete',evidence:[]}];
  return this.run('mutate',ctx=>this.#repo.replace(ctx,value.metadata.id,value.metadata.revision,
   {...value,metadata:{...value.metadata,revision:revision.parse(value.metadata.revision+1),updatedAt:new Date().toISOString()},
    payload:{...value.payload,fields:{text:turns.map(t=>t.text).join('\n'),turns}}},true),true);
 }
 setBackupPermission(id:string,expected:number,enabled:boolean,confirmed:boolean){return this.run('mutate',ctx=>this.#repo.setBackupPermission(ctx,id,expected,enabled,confirmed),true);}
 async previewAttachment(recordId:string,sourceId:string,confirmed:boolean){
  return this.run('retrieve',async ctx=>{
   const bytes=await this.#repo.readAttachment(ctx,recordId,sourceId,confirmed);
   try{if(bytes.length>64*1024)throw new Error('QUOTA');return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
   finally{bytes.fill(0);}
  });
 }
 async captureDocument(file:File){
  if(file.size<1||file.size>15*1024*1024)throw new Error('QUOTA');
  return this.run('capture',async ctx=>{
   const bytes=new Uint8Array(await file.arrayBuffer());
   try{return await this.#repo.createDocument(ctx,file.name,file.type||'application/octet-stream',bytes,true);}
   finally{bytes.fill(0);}
  });
 }
 remove(id:string,rev:number,confirmed:boolean){return this.run('mutate',ctx=>this.#repo.remove(ctx,id,rev,confirmed),true);}
 close(){if(this.#closed)return;this.#closed=true;this.#lock.close();this.#active.clear();this.#listeners.clear();}
}
