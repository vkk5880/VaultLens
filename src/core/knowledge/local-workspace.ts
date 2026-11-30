import {dictateLocal,readLocal} from '../tools/local-speech';
import {runLocalLanguage} from '../tools/local-language';
import type {LanguageAction} from '../tools/local-language';
import {AttachmentWorkspace} from './attachment-workspace';
import type {AttachmentFeature} from './attachment-workspace';
import type {TextMime} from './text-import';
import type {PdfPreview} from './pdf-import';
import type {DatasetManifest} from './dataset';
import type {DatasetOptions,DatasetPage,WorkbookSheetPage,AnalyticsExportReceipt} from './analytics-client';
import {validateSheetPageBounds} from './analytics-client';
export type {DatasetPage,WorkbookSheetPage,WorkbookSheetPageRow,AnalyticsExportReceipt} from './analytics-client';
import {pendingWorkspaceWrites,storageActivity} from '../storage/storage-management';
import {LocalAudit} from '../telemetry/audit';
import {withWriter} from '../storage/writer-lock';
import {listPortableTombstones} from '../storage/backup-tombstones';
import type {BackupSelection} from '../storage/backup-export';
import {inspectBackup} from '../storage/restore';
import {restoreNormalBackup} from '../storage/restore-normal';
import {finishTransition} from './policy-transition';
import type {CommittedTransition} from './policy-transition';
import { VaultWorkspace } from './vault-workspace';
import { recoverStaticSetup } from '../policy/static-recovery';
import type {WorkspaceRelease} from '../../sw/offline-setup';
export type {WorkspaceRelease} from '../../sw/offline-setup';
export {createWorkspaceRelease} from './workspace-release';
import {createWorkspaceRelease,hasLocalLanguageModelApi} from './workspace-release';
import type {DeviceState} from '../ai/adapters/device';
import type {AnalyticsResult} from '../tools/analytics-result';
import {AnalyticsResultHandoff,createWorkspaceAnalyticsDelegate} from '../tools/analytics-agent-adapter';
import type {CapturedAnalyticsEntry} from '../tools/analytics-agent-adapter';
import type {AnalyticsDelegate} from '../tools/registry';
import type {ReviewConflict} from '../sync/conflict-review';
import {prepareNormalSync} from '../sync/sync-crypto';
import {cleanupIntent} from '../sync/cleanup-adapter';
import type {PreparedSync} from '../sync/sync-crypto';
import {restoreRemoteNormal} from '../sync/recovery-read';
import type {KeyEnvelope} from '../crypto/key-envelope';
import type {Tier} from '../sync/account-scope';
import { WorkspaceOnlineRuntime } from '../../sw/offline-setup';
import { CHAT_PROMPT_LIMIT, createOperation } from '../contracts/runtime';
import type { OperationContext } from '../contracts/runtime';
import type { NormalRecord, ReceiptRow } from '../storage/schema';
import { normalRecord } from '../storage/schema';
import { openKnowledgeDb } from '../storage/db';
import type { UpdateReport } from '../../sw/update-coordinator';
import type { KnowledgeDb } from '../storage/db';
import { localProfile } from '../storage/local-state';
import { readEpoch } from '../storage/transactions';
import { KnowledgeRepository } from './repository';
import { captureValue } from './capture';
import type { CaptureInput } from './capture';
import {CloudDrafts,cloudIntentSchema} from './cloud-drafts';
import {threadSchema} from '../storage/schema';
import { ChatDrafts } from './drafts';
import { IndexJobs } from './index-jobs';
import { IngestionJobs } from './ingestion';
import { ingestSavedText } from './ingest-text';
import { SearchService } from './search-service';
import { PersistentIndex } from './persistent-index';
import { canUse } from '../contracts/capabilities';
import type { Capability } from '../contracts/capabilities';
import {WorkspaceInference,extractSearchTerms,hasWorkspaceListIntent,KIND_SYNONYMS} from '../ai/workspace-inference';
import {buildSanitizedCloudPrompt,refineSanitizedPromptWithLocalAI} from '../ai/protected-cloud-sanitizer';
import type {CloudSendGateResult,ProtectedMatchItem} from '../ai/protected-cloud-sanitizer';
import {publicQuestion,redactSensitiveText} from '../ai/redaction';
import {MAX_INLINE} from '../ai/media-capability';
import type {CloudMediaSelection} from '../ai/media-capability';
import {normalizedSourceText} from './provenance';
import {deriveSmartTitleSync,isPlaceholderTitle,refineTitleWithModel} from '../ai/auto-title';
import type {ComposerMode} from '../ai/route-policy';
import type {ExecutionTrace} from '../ai/execution-trace';
import type {LocalAnswer} from '../ai/workspace-inference';
import { createThread,appendTurn,appendExchange } from './chats';
import {resolveChatSource,saveCompletedNote} from './notes';
import {resumeLocalDeletion} from './cleanup';
import {reconcileIndex} from './index-recovery';
import {indexRecord} from './indexing';
import {recoverNormalBlob} from '../storage/recovery';
import {repairCanonicalBudget} from '../storage/canonical-budget';
import {authorizeResolved} from '../policy/engine';
import {allowsTransfer} from '../policy/transfer';
import type {DispatchOutcome} from '../policy/dispatch';
import {policy} from '../contracts/domain';
import type {Source} from '../contracts/domain';
import {allowsNormalPolicyChange} from '../policy/policy-change';
import type {NormalPermission,PolicyChangeReview} from '../policy/policy-change';
import {readServerCloudModels} from '../policy/server-models-and-privacy';
import type {OfflineDownloadProgress} from '../policy/server-models-and-privacy';

export interface AnalyticsCsvExportReview{
 readonly filename:string;
 readonly csv:string;
 readonly bytes:number;
 readonly source:Source;
}

/** Local capture only: no cloud, Vault content, model execution or sync. */
export class LocalWorkspace {
 private readonly lifetime=new AbortController();
 private readonly instanceId=crypto.randomUUID();
 private trace:{id:string;revision:number;value:ExecutionTrace}|undefined;
 private chatAnalytics:{id:string;revision:number;results:ReadonlyMap<string,AnalyticsResult>}|undefined;
 private vault:VaultWorkspace|undefined;
 private vaultOpening:Promise<VaultWorkspace>|undefined;
 private readonly online:WorkspaceOnlineRuntime;
 private readonly inference:WorkspaceInference|undefined;
 private preparingOffline=false;
 private localAILease:AbortController|undefined;
 private strictTask:ReturnType<WorkspaceOnlineRuntime['enforceDeviceOnly']>|undefined;
 private get inferenceBusy(){return !!this.localAILease||!!this.onlineOpening||!!this.strictTask||!!this.inference?.busy||!!this.inference?.device.busy;}
 get chatAIIdle(){return !this.lifetime.signal.aborted&&!this.inferenceBusy&&!this.online.busy&&!this.onlineAllowed&&!this.preparingOffline&&!this.vaultOpening&&!this.vault?.busy;}
 get canPreemptIdleOnline(){return !this.lifetime.signal.aborted&&!this.inferenceBusy&&!this.online.busy&&this.onlineAllowed&&!this.preparingOffline&&!this.vaultOpening&&!this.vault?.busy;}
 get nativeAiReady(){return this.inference?((this.inference.device.nativeReady??(this.inference.device.state==='ready'))&&this.inference.device.state==='ready'):false;}
 private setupTask:Promise<void>|undefined;
 private readonly active=new Map<string,OperationContext>();
 private starting=0;
 private onlineOpening:{kind:'inference'|'sync'|'backup'|'live'|'export';lease:AbortController;settled:Promise<void>}|undefined;
 private get localWorkBusy(){return this.starting>0||this.active.size>0;}
 private async openOnline<T>(kind:'inference'|'sync'|'backup'|'live'|'export',signal:AbortSignal,work:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  if(signal.aborted||this.lifetime.signal.aborted||this.inferenceBusy||this.online.busy||(this.online.onlineAllowed&&kind!=='inference')||this.preparingOffline||this.vaultOpening||this.vault?.busy)throw new Error('BUSY');
  const lease=new AbortController();
   let settle!:()=>void;
   const settled=new Promise<void>(resolve=>{settle=resolve;});
   this.onlineOpening={kind,lease,settled};
  const combined=AbortSignal.any([signal,this.lifetime.signal,lease.signal]);
  try{
   if(this.vault?.snapshot().unlocked)await this.vault.lock();
   if(combined.aborted)throw new Error('CANCELLED');
   return await work(combined);
  }finally{if(this.onlineOpening?.lease===lease)this.onlineOpening=undefined;settle();}
 }
 private readonly syncReviews=new Map<string,{prepared:PreparedSync;current:()=>boolean}>();
 private readonly policyReviews=new Map<string,PolicyChangeReview>();
 private readonly repo:KnowledgeRepository;
 private readonly attachments:AttachmentWorkspace;
 private readonly analyticsHandoff:AnalyticsResultHandoff;
 private readonly drafts:ChatDrafts;
 private readonly index:IndexJobs;
 private readonly ingestion:IngestionJobs;
 private readonly changes:BroadcastChannel|undefined;
 private readonly isCurrent:(ctx:OperationContext)=>boolean;
 private constructor(private readonly db:KnowledgeDb,private readonly profileId:string,onChange:()=>void,
  private readonly ftsCapability:()=>Capability|undefined,private readonly transitionVerified:()=>boolean,private readonly recoveryVerified:()=>boolean,private readonly release?:WorkspaceRelease){
  const current=(ctx:OperationContext)=>!this.lifetime.signal.aborted&&ctx.profileId===profileId&&
   !ctx.signal.aborted&&performance.now()<ctx.deadline&&this.active.get(ctx.operationId)===ctx&&['capture','retrieve','mutate'].includes(ctx.purpose);
  this.isCurrent=current;
  this.online=new WorkspaceOnlineRuntime(db,profileId,release);
  this.repo=new KnowledgeRepository(db,{current,allowsReceipt:(ctx,receipt)=>current(ctx)&&ctx.profileId===receipt.profileId&&ctx.operationId===receipt.operationId&&ctx.purpose==='mutate',allows:(ctx,meta,op,effective)=>
   current(ctx)&&meta.profileId===profileId&&meta.policy.storage==='NORMAL'&&effective.storage==='NORMAL'&&
   (op==='read'||ctx.purpose==='capture'||ctx.purpose==='mutate')&&authorizeResolved(ctx,{
    fence:{profileId,policyEpoch:ctx.policyEpoch,accountGeneration:0,unlockGeneration:0,runtimeGeneration:0},
    scope:{strict:'STRICT_PENDING',vaultUnlocked:false,chatLocalOnly:true,humanConfirmed:op==='write',
     publicReviewed:false,capabilityVerified:false,ciphertextVerified:false,ciphertextOptIn:false},
   },meta,effective,op==='read'?'local-read':'mutate').allowed,
   allowsSync:(ctx,_value,prepared)=>{const review=this.syncReviews.get(ctx.operationId);return current(ctx)&&review?.prepared===prepared&&review.current();},
   allowsPolicyChange:(ctx,before,after)=>{
    const review=this.policyReviews.get(ctx.operationId);
    return current(ctx)&&!!review&&allowsNormalPolicyChange(before,after,review);
   }});
  this.attachments=new AttachmentWorkspace(db,this.repo,current,release?.attachments);
  const externalHandoff=(release?.inference?.analytics as {readonly handoff?:unknown}|undefined)?.handoff;
  this.analyticsHandoff=externalHandoff instanceof AnalyticsResultHandoff?externalHandoff:new AnalyticsResultHandoff();
  const runDatasetRetrieve=<T>(ctx:OperationContext,work:(c:OperationContext)=>Promise<T>):Promise<T>=>
   current(ctx)?work(ctx):this.run('retrieve',async rCtx=>{
    if(rCtx.policyEpoch!==ctx.policyEpoch||ctx.profileId!==profileId)throw new Error('STALE_OPERATION');
    return work(rCtx);
   },ctx.signal);
  const analyticsDelegate:AnalyticsDelegate|undefined=release?.inference?.analytics??(release?.attachments?.current('analytics')?createWorkspaceAnalyticsDelegate({
   available:()=>this.attachments.available('analytics'),
   current:async ctx=>!this.lifetime.signal.aborted&&ctx.profileId===profileId&&!ctx.signal.aborted&&performance.now()<ctx.deadline&&(await readEpoch(this.db))===ctx.policyEpoch,
   loadManifest:(ctx,id,revision)=>runDatasetRetrieve(ctx,rCtx=>this.attachments.csvLoad(rCtx,id,revision)),
   queryDataset:(ctx,manifest,query)=>runDatasetRetrieve(ctx,rCtx=>this.attachments.csvQuery(rCtx,manifest,query)),
  },this.analyticsHandoff):undefined);
  this.inference=release?.inference?new WorkspaceInference(db,this.online.inferenceRuntime(),{...release.inference,...(analyticsDelegate?{analytics:analyticsDelegate}:{})},async receipt=>this.cleanup(receipt.operationId),signal=>this.vault?this.vault.readUnlockedForLocalAI(signal):Promise.resolve([])):undefined;
  this.drafts=new ChatDrafts(db,this.repo,current);
  this.index=new IndexJobs(db,current,this.repo);
  this.ingestion=new IngestionJobs(db,current,this.repo);
  this.changes=typeof BroadcastChannel==='function'?new BroadcastChannel('vaultlens:knowledge-changed'):undefined;
  if(this.changes)this.changes.onmessage=event=>{
   const senderId=(event?.data as {senderId?:unknown}|null)?.senderId;
   if(senderId===this.instanceId)return;
   this.trace=undefined;this.chatAnalytics=undefined;this.analyticsHandoff.clearAll();this.attachments.close();this.cancelAI();onChange();
  };
 }
 static async open(onChange:()=>void,onBlocked:()=>void,beforeUpgrade?:(from:number,to:number)=>Promise<boolean>,
  ftsCapability:()=>Capability|undefined=()=>undefined,transitionVerified:()=>boolean=()=>false,recoveryVerified:()=>boolean=()=>false,release?:WorkspaceRelease){
  const resolvedRelease=release??createWorkspaceRelease(((import.meta as {env?:Readonly<Record<string,unknown>>}).env)??{});
  const db=await openKnowledgeDb(onBlocked,beforeUpgrade);
  try{await recoverStaticSetup(db,AbortSignal.timeout(10000));
   const workspace=new LocalWorkspace(db,await localProfile(db),onChange,ftsCapability,transitionVerified,recoveryVerified,resolvedRelease);
   try{await workspace.run('mutate',ctx=>repairCanonicalBudget(db,workspace.repo,ctx));return workspace;}
   catch(error){workspace.close();throw error;}
  }
  catch(error){db.close();throw error;}
 }
 close(){this.trace=undefined;this.chatAnalytics=undefined;this.analyticsHandoff.clearAll();this.attachments.close();this.onlineOpening?.lease.abort();this.localAILease?.abort();this.inference?.close();this.lifetime.abort();this.vault?.close();this.online.close();this.active.clear();this.policyReviews.clear();this.syncReviews.clear();this.changes?.close();
  if(this.setupTask)void this.setupTask.finally(()=>this.db.close()).catch(()=>{});else this.db.close();}
 async openVault(){
  if(this.lifetime.signal.aborted)throw new Error('CANCELLED');
  if(this.vault)return this.vault;
  if(!this.vaultOpening)this.vaultOpening=VaultWorkspace.open(this.db,this.profileId,this.lifetime.signal).then(vault=>{
   if(this.lifetime.signal.aborted){vault.close();throw new Error('CANCELLED');}
   this.vault=vault;return vault;
  }).finally(()=>{this.vaultOpening=undefined;});
  return this.vaultOpening;
 }
 get vaultUnlocked():boolean{
  const s=this.vault?.snapshot();
  return Boolean(s?.unlocked&&!s.pending);
 }
 async checkVaultStatus():Promise<{configured:boolean;unlocked:boolean}>{
  try{
   const v=await this.openVault();
   const s=v.snapshot();
   return {configured:s.configured,unlocked:s.unlocked&&!s.pending};
  }catch{
   return {configured:false,unlocked:false};
  }
 }
 syncSubscribe=(listener:()=>void)=>this.online.sync.subscribe(listener);
 get syncEnabled(){return this.online.sync.enabled;}
 get syncAccountLabel(){const a=this.online.sync.account;return a?.email??a?.displayName??a?.uid??null;}
 get syncAccountProfile():{readonly uid:string;readonly email:string|null;readonly displayName:string|null;readonly photoURL?:string|null}|null{
  const a=this.online.sync.account;
  if(!a)return null;
  const withPhoto=a as {readonly photoURL?:string|null};
  return {
   uid:a.uid,
   email:a.email,
   displayName:a.displayName,
   ...(withPhoto.photoURL!==undefined?{photoURL:withPhoto.photoURL}:{}),
  };
 }
 get onlineAllowed(){return this.online.onlineAllowed;}
 routingStatus(){return this.online.routingStatus();}
 chatAnalyticsResults(id:string,revision:number):ReadonlyMap<string,AnalyticsResult>|undefined{
  return this.chatAnalytics?.id===id&&this.chatAnalytics.revision===revision?this.chatAnalytics.results:undefined;
 }
 async executionTrace(id:string,revision:number){return this.run('retrieve',async ctx=>{
  const row=await this.repo.read(ctx,id);await this.repo.assertEpoch(ctx);
  return row?.metadata.revision===revision&&this.trace?.id===id&&this.trace.revision===revision?this.trace.value:null;
 });}
 get strictState(){return this.online.strictState;}
 async enforceDeviceOnly(){
   if(this.strictTask)return this.strictTask;
   const opening=this.onlineOpening;
   this.analyticsHandoff.clearAll();
   this.attachments.analytics.clearReceipts();
   opening?.lease.abort();this.localAILease?.abort();this.inference?.stop();
   // Keep new inference and online setup blocked until teardown settles.
   const task=(async()=>{await opening?.settled;return this.online.enforceDeviceOnly(this.lifetime.signal);})();
   this.strictTask=task;
   try{return await task;}finally{if(this.strictTask===task)this.strictTask=undefined;}
  }
 async privacyActivity(){return this.run('retrieve',async ctx=>{
  const rows=await new LocalAudit(this.db).list(ctx.profileId);await this.repo.assertEpoch(ctx);
  return rows.map(({category,outcome,timestamp,reason,policyEpoch})=>({category,outcome,timestamp,reason,policyEpoch}));
 });}
 get syncSelected(){return this.online.sync.selection!==null;}
 get syncTiers(){const s=this.online.sync.selection;return {normal:!!s&&this.online.sync.accounts.enabled(s,'NORMAL'),vault:!!s&&this.online.sync.accounts.enabled(s,'VAULT')};}
 async connectSync(confirmed:boolean){return this.openOnline('sync',this.lifetime.signal,signal=>this.online.connectSync(confirmed,signal));}
 async disconnectSync(){await this.online.endOnline(this.lifetime.signal);this.changed();}
 async optInSync(tier:Tier,enabled:boolean,confirmed:boolean){
  const host=this.online.sync,s=host.selection;if(!s||!confirmed)throw new Error('POLICY_DENIED');
  if(enabled)await host.optIn(tier,true);
  else{await host.engine().revoke(s,tier,true);await this.disconnectSync();}
 }
 async setupNormalSync(retain:(material:{secret:string;namespace:string;keyId:string;envelope:KeyEnvelope})=>Promise<boolean>){
  return this.online.sync.setupNormal(true,retain);
 }
 async stageNormalSync(id:string,expected:number,secret:string,confirmed:boolean){
  if(!confirmed)throw new Error('POLICY_DENIED');
  const result=await this.run('mutate',async ctx=>{
   const before=await this.repo.read(ctx,id);
   if(!before||before.metadata.revision!==expected||!['note','chat'].includes(before.metadata.kind)||before.metadata.lineage.length)
    throw new Error('CONFLICT');
   const old=before.metadata.policy;
   const nextEgress=old.egress==='APPROVED_CLOUD'?'APPROVED_CLOUD':'CIPHERTEXT_ONLY';
   const changed=old.egress!==nextEgress||old.sync!=='CIPHERTEXT_OPT_IN';
   const value=normalRecord.parse({...before,metadata:{...before.metadata,revision:expected+1,updatedAt:new Date().toISOString(),
    policy:changed?{storage:'NORMAL',egress:nextEgress,sync:'CIPHERTEXT_OPT_IN',version:old.version+1}:old}});
   const review=await this.online.sync.prepareNormal(value,secret,true);
   this.syncReviews.set(ctx.operationId,review);
   if(changed)this.policyReviews.set(ctx.operationId,{confirmed:true,independentPublic:nextEgress==='APPROVED_CLOUD',ciphertextOptIn:true});
   try{return await this.repo.saveWithSync(ctx,value,expected,review.prepared,changed);}
   finally{this.syncReviews.delete(ctx.operationId);this.policyReviews.delete(ctx.operationId);}
  });
  this.changed();return {receipt:result,cleanup:await this.cleanup(result.operationId)};
 }
 async stageVaultSync(id:string,expected:number,confirmed:boolean){const vault=await this.openVault();return vault.stageSync(this.online.sync,id,expected,confirmed);}
 syncQueue(){return this.online.sync.queueStatus();}
 async dispatchSync(id:string,confirmed:boolean,normalSecret:string){
  return this.online.sync.dispatchQueued(id,confirmed,normalSecret,async(wire,current)=>{
   const vault=await this.openVault();return vault.proveSync(wire,current);
  });
 }
 async resolveSyncConflict(id:string,secret:string,review:ReviewConflict,confirmed:boolean){
  if(!confirmed)throw new Error('POLICY_DENIED');
  const host=this.online.sync,target=await host.conflictTarget(id);
  if(target.tier==='VAULT'){
   const vault=await this.openVault();return vault.resolveSyncConflict(host,id,target.recordId,target.revision,review);
  }
  const result=await this.run('mutate',async ctx=>{
   const before=await this.repo.read(ctx,target.recordId);
   if(!before||before.metadata.revision!==target.revision)throw new Error('CONFLICT');
   const access=await host.unlockNormal(secret),resolution=await host.prepareConflict(id,before,access,review);
   const value=normalRecord.parse(resolution.value);
   const prepared=await prepareNormalSync(host.keys.keys,{...access,current:resolution.current},resolution.header,value,id);
   this.syncReviews.set(ctx.operationId,{prepared,current:resolution.current});
   try{return await this.repo.saveWithSync(ctx,value,target.revision,prepared);}
   finally{this.syncReviews.delete(ctx.operationId);}
  });
  this.changed();await this.cleanup(result.operationId);return result;
 }
 async recoverRemoteSync(tier:Tier,envelope:unknown,password:string,after:string|null,confirmed:boolean,
  approve:(records:number,tombstones:number,conflicts:number)=>Promise<boolean>){
  const host=this.online.sync,selection=host.selection;
  if(!selection||!confirmed)throw new Error('POLICY_DENIED');
  const batch=await host.recoverRemote(tier,envelope,password,after,true,this.lifetime.signal);
  const current=()=>host.selection===selection&&host.accounts.enabled(selection,tier)&&host.enabled;
  if(tier==='VAULT'){
   const vault=await this.openVault();
   return vault.recoverRemote(batch,approve,current);
  }
  const result=await this.run('mutate',ctx=>restoreRemoteNormal(this.db,ctx,batch,approve,()=>this.isCurrent(ctx)&&current()));
  this.changed();return result;
 }
 pendingSyncActions(){return this.online.sync.pendingActions();}
 async applyRemoteRevocation(id:string,confirmed:boolean){return this.online.sync.applyRevocation(id,confirmed);}
 async cleanupRemote(id:string,confirmed:boolean){return this.online.sync.cleanup(id,confirmed);}
 async beginBackupSession(confirmed:boolean){if(!confirmed||!this.recoveryVerified()||this.syncSelected)throw new Error('POLICY_DENIED');return this.openOnline('backup',this.lifetime.signal,signal=>this.online.beginBackupSession(confirmed,signal));}
 async endBackupSession(){return this.online.endBackupSession();}
 async exportBackup(tier:Tier,ids:readonly BackupSelection[],password:string,includeSecrets:boolean,includeHistory:boolean,confirmed:boolean){
  if(!this.recoveryVerified()||!confirmed||!this.online.backupActive)throw new Error('POLICY_DENIED');
  if(tier==='VAULT'){
   const vault=await this.openVault();
   return vault.exportBackup(this.online.sync,ids,password,includeSecrets,includeHistory,confirmed,this.lifetime.signal);
  }
  return this.online.sync.exportBackup(ids,password,{tier:'NORMAL',namespace:crypto.randomUUID(),includeHistory},confirmed,this.lifetime.signal);
 }
 storageActivity(){return this.run('retrieve',ctx=>storageActivity(this.db,ctx,()=>this.isCurrent(ctx)));}
 /** Delete only the bounded, explicitly reviewed local Normal revisions through canonical cleanup. */
 async removeListedNormal(approve:(count:number)=>Promise<boolean>){
  if(this.onlineAllowed||this.syncSelected)throw new Error('POLICY_DENIED');
  const snapshot=await this.list();
  if(snapshot.partial)throw new Error('QUOTA');
  const selection=snapshot.records.map(({metadata:m})=>({id:m.id,revision:m.revision}));
  if(!selection.length||!await approve(selection.length))return {removed:0,pending:0,failed:0};
  let removed=0,pending=0,failed=0;
  for(const item of selection){
   if(this.lifetime.signal.aborted||this.onlineAllowed||this.syncSelected){failed+=selection.length-removed-failed;break;}
   try{const result=await this.delete(item.id,item.revision);removed++;if(result.cleanup!=='cleaned')pending++;}
   catch{failed++;}
  }
  return {removed,pending,failed};
 }
 async backupCandidates(tier:Tier){
  if(tier==='VAULT'){const vault=await this.openVault();return vault.list(true);}
  return this.run('retrieve',async ctx=>{
   const result=await this.repo.scanLocal(ctx);if(result.partial)throw new Error('QUOTA');
   const markers=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
    if(!this.isCurrent(ctx)||await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
    return listPortableTombstones(this.db,ctx.profileId,'NORMAL');
   }));
   return [...result.records.filter(({metadata:m})=>m.policy.egress!=='NEVER').map(record=>({id:record.metadata.id,revision:record.metadata.revision,kind:record.metadata.kind,title:record.payload.title})),...markers];
  });
 }
 get recoveryEnabled(){return this.recoveryVerified();}
 inspectBackup(file:File){return inspectBackup(file);}
 async restoreBackup(file:File,password:string,sourcePassword:string,approve:(count:number,conflicts:number)=>Promise<boolean>){
  if(!this.recoveryVerified())throw new Error('POLICY_DENIED');
  const header=await inspectBackup(file);
  if(header.tier==='VAULT'){
   const vault=await this.openVault();
   return vault.restoreBackup(file,password,header.namespace,sourcePassword,approve,this.recoveryVerified);
  }
  const result=await this.run('mutate',ctx=>restoreNormalBackup(this.db,ctx,file,password,header.namespace,{
   current:context=>this.isCurrent(context)&&this.recoveryVerified(),
   approve:(_context,count,conflicts)=>approve(count,conflicts)
  }));
  this.changed();
  await this.repairIndex().catch(()=>{});
  return result;
 }
 get vaultMovesEnabled(){return this.transitionVerified();}
 async recordPrivacyStatus(id:string,revision:number){
  return this.run('retrieve',async ctx=>{
   const row=await this.repo.read(ctx,id);
   if(!row||row.metadata.revision!==revision)throw new Error('STALE_OPERATION');
   const state=await this.db.transaction('r',[this.db.settings,this.db.mutationJournal],async()=>{
    await this.repo.assertEpoch(ctx);
    const pending=!!await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first();
    const cleanup=await this.db.settings.where('key').startsWith('sync:cleanup:'+ctx.profileId+':').limit(1001).toArray();
    if(cleanup.length>1000)throw new Error('QUOTA');
    const remoteCleanupPending=cleanup.map(entry=>{if(typeof entry.value!=='string')throw new Error('INVALID_DATA');return cleanupIntent.parse(JSON.parse(entry.value));}).some(intent=>intent.recordId===id);
    await this.repo.assertEpoch(ctx);
    return {pending,remoteCleanupPending};
   });
   const vault=this.vault?.snapshot();
   return {...state,locked:!vault?.unlocked||vault.pending};
  });
 }
 async moveToVault(id:string,rev:number,confirmed:boolean){
  const vault=await this.openVault();
  const result=await vault.moveToVault(id,rev,confirmed,this.transitionVerified);
  this.changed();return result;
 }
 async moveToNormal(id:string,rev:number,confirmed:boolean){
  const vault=await this.openVault();
  const result=await vault.moveToNormal(id,rev,confirmed,this.transitionVerified);
  const cleanup=await this.finishVaultMove(result);this.changed();return {...result,cleanup};
 }
 async resumeVaultMoves(){
  const vault=await this.openVault(),result=await vault.resumeMoves(this.transitionVerified,h=>this.finishVaultMove(h));
  this.changed();return result;
 }
 private async finishVaultMove(handoff:CommittedTransition){
  if(!this.transitionVerified())return 'pending' as const;
  return this.run('mutate',ctx=>finishTransition(this.db,ctx,{...handoff,policyEpoch:ctx.policyEpoch},{
   current:this.isCurrent,
   purgeAndVerify:async context=>{
    if(!this.transitionVerified())return false;
    if(await this.db.indexState.where('profileId').equals(context.profileId).count()===0)return true;
    if(!canUse('fts',this.ftsCapability(),true))return false;
    return this.persistent(context).cleanup(context,true);
   }
  })).catch(()=> 'pending' as const);
 }
 /** Advisory update report: no data, identifiers or update/egress authorization. */
 async updateReport():Promise<UpdateReport>{
  const busy=()=>this.starting+this.active.size+Number(this.inferenceBusy)+Number(this.online.busy)+Number(this.preparingOffline)+Number(!!this.vaultOpening)+Number(!!this.vault?.snapshot().unlocked||!!this.vault?.busy);
  const before=busy();
  const state=await pendingWorkspaceWrites(this.db,this.profileId);
  return Object.freeze({epoch:state.epoch,dbVersion:this.db.verno,acknowledged:state.strict&&this.strictState==='STRICT_READY'&&!this.lifetime.signal.aborted,
   activeJobs:Math.max(before,busy()),pendingWrites:state.pendingWrites});
 }
 async prepareOffline(explicit:boolean,signal:AbortSignal,onProgress?:(progress:OfflineDownloadProgress)=>void){
  if(signal.aborted||this.localWorkBusy||this.inferenceBusy||this.online.busy||this.preparingOffline||this.vaultOpening||this.vault?.busy||this.lifetime.signal.aborted)throw new Error('BUSY');
  this.preparingOffline=true;
  if(this.vault?.snapshot().unlocked)try{await this.vault.lock();}catch{this.preparingOffline=false;throw new Error('POLICY_DENIED');}
  this.setupTask=(this.online as unknown as {prepare(e:boolean,s:AbortSignal,p?:(info:OfflineDownloadProgress)=>void):Promise<void>}).prepare(explicit,AbortSignal.any([signal,this.lifetime.signal]),onProgress);
  try{return await this.setupTask;}
  finally{this.preparingOffline=false;this.setupTask=undefined;}
 }
 private async run<T>(purpose:'capture'|'retrieve'|'mutate',work:(ctx:OperationContext)=>Promise<T>,signal?:AbortSignal){
  if(signal?.aborted||this.lifetime.signal.aborted||this.preparingOffline)throw new Error('STALE_OPERATION');
  const operationId=crypto.randomUUID();
  this.starting++;
  let registered=false;
  try{
   const policyEpoch=await readEpoch(this.db);
   if(signal?.aborted||this.lifetime.signal.aborted||this.preparingOffline)throw new Error('STALE_OPERATION');
   const ctx=createOperation({operationId,profileId:this.profileId,policyEpoch,
    configVersion:1,capabilityVersion:1,purpose},90000,signal?AbortSignal.any([this.lifetime.signal,signal]):this.lifetime.signal);
   this.active.set(operationId,ctx);registered=true;this.starting--;
   if(!this.isCurrent(ctx))throw new Error('STALE_OPERATION');
   const result=await work(ctx);
    // A committed mutation may legitimately advance the epoch; never report a
    // successful read after its operation was cancelled or its epoch changed.
    if(purpose==='retrieve'&&(!this.isCurrent(ctx)||await readEpoch(this.db)!==ctx.policyEpoch||!this.isCurrent(ctx)))throw new Error('STALE_OPERATION');
    return result;
  }finally{if(!registered)this.starting--;this.active.delete(operationId);}
 }
 private changed(){this.attachments.close();this.changes?.postMessage({type:'invalidate',senderId:this.instanceId});}
 private persistent(ctx:OperationContext){
  return new PersistentIndex(this.db,this.repo,()=>{
   if(!this.isCurrent(ctx))throw new Error('STALE_OPERATION');
   return ctx;
  },this.ftsCapability);
 }
 private async cleanup(operationId:string){
  return this.run('mutate',ctx=>resumeLocalDeletion(this.db,ctx,operationId,{
   current:this.isCurrent,
   purgeExternal:async context=>{
    if(await this.db.indexState.where('profileId').equals(context.profileId).count()===0)return true;
    if(!canUse('fts',this.ftsCapability(),true))return false;
    return this.persistent(context).cleanup(context,true);
   },
  })).catch(()=> 'pending' as const);
 }
 private async indexSaved(id:string,revision:number){
  try{return await this.run('retrieve',ctx=>ingestSavedText(this.repo,this.ingestion,this.index,ctx,id,revision));}
  catch{return 'PARTIAL';}
 }
 async capture(input:CaptureInput){
  const receipt=await this.run('capture',ctx=>this.repo.save(ctx,captureValue(ctx.profileId,input),null));
  this.changed();
  return {receipt,index:await this.indexSaved(receipt.id,receipt.revision)};
 }
 attachmentAvailable(feature:AttachmentFeature){return this.attachments.available(feature)&&(feature!=='image'||this.inference?.imageAvailable===true);}
 async attachOriginal(id:string,rev:number,file:File,signal:AbortSignal){const receipt=await this.run('mutate',c=>this.attachments.attach(c,id,rev,file),signal);this.changed();await this.indexSaved(id,receipt.revision);await this.cleanup(receipt.operationId);return receipt;}
 previewOffice(id:string,revision:number,format:'docx'|'xlsx',signal:AbortSignal){return this.run('retrieve',ctx=>this.attachments.officePreview(ctx,id,revision,format),signal);}
 previewOptionalMedia(id:string,revision:number,mime:'image/png'|'image/jpeg'|'video/mp4',signal:AbortSignal){return this.run('retrieve',ctx=>this.attachments.mediaPreview(ctx,id,revision,mime),signal);}
 async confirmOptionalAttachment(id:string,revision:number,preview:object,signal:AbortSignal){const receipt=await this.run('mutate',ctx=>this.attachments.confirmOptional(ctx,id,revision,preview),signal);this.changed();await this.indexSaved(id,receipt.revision);await this.cleanup(receipt.operationId);return receipt;}
 previewAttachmentText(id:string,rev:number,mime:TextMime,signal:AbortSignal){return this.run('retrieve',c=>this.attachments.textPreview(c,id,rev,mime),signal);}
 async confirmAttachmentText(id:string,rev:number,p:object,signal:AbortSignal){const receipt=await this.run('mutate',c=>this.attachments.textConfirm(c,id,rev,p,true),signal);this.changed();await this.indexSaved(id,receipt.revision);await this.cleanup(receipt.operationId);return receipt;}
 previewAttachmentPdf(id:string,rev:number,start:number,end:number,signal:AbortSignal){return this.run('retrieve',c=>this.attachments.pdfPreview(c,id,rev,start,end),signal);}
 async confirmAttachmentPdf(id:string,rev:number,p:PdfPreview,partial:boolean,signal:AbortSignal){const receipt=await this.run('mutate',c=>this.attachments.pdfConfirm(c,id,rev,p,true,partial),signal);this.changed();await this.indexSaved(id,receipt.revision);await this.cleanup(receipt.operationId);return receipt;}
 inspectAttachmentCsv(id:string,rev:number,delimiter:DatasetOptions['delimiter'],signal:AbortSignal){return this.run('retrieve',c=>this.attachments.csvHeader(c,id,rev,delimiter),signal);}
 previewWorkbookDataset(id:string,rev:number,opts:import('./analytics-client').WorkbookOptions,signal:AbortSignal){return this.run('retrieve',c=>this.attachments.workbookPreview(c,id,rev,opts),signal);}
 previewAttachmentCsv(id:string,rev:number,opts:DatasetOptions,signal:AbortSignal){return this.run('retrieve',c=>this.attachments.csvPreview(c,id,rev,opts),signal);}
 confirmAttachmentCsv(m:DatasetManifest,partial:boolean,signal:AbortSignal){return this.run('mutate',c=>this.attachments.csvConfirm(c,m,true,partial),signal);}
 loadAttachmentDataset(id:string,rev:number,signal:AbortSignal){return this.run('retrieve',c=>this.attachments.csvLoad(c,id,rev),signal);}
 async readAttachmentDatasetPage(id:string,revision:number,offset:number,limit:number,signal:AbortSignal):Promise<DatasetPage|null>{
  if(signal.aborted)throw new Error('CANCELLED');
  if(!this.attachmentAvailable('analytics'))throw new Error('MODEL_UNAVAILABLE');
  validateSheetPageBounds(offset,limit);
  return this.run('retrieve',async ctx=>{
   const page=await this.attachments.datasetPage(ctx,id,revision,offset,limit);
   if(!this.isCurrent(ctx))throw new Error('STALE_OPERATION');
   await this.repo.assertEpoch(ctx);
   return page;
  },signal);
 }
 async readAttachmentWorkbookSheetPage(id:string,revision:number,sheetName:string|undefined,offset:number,limit:number,signal:AbortSignal):Promise<WorkbookSheetPage>{
  if(signal.aborted)throw new Error('CANCELLED');
  if(!this.attachmentAvailable('office')||!this.attachmentAvailable('analytics'))throw new Error('MODEL_UNAVAILABLE');
  validateSheetPageBounds(offset,limit);
  return this.run('retrieve',async ctx=>{
   const page=await this.attachments.workbookSheetPage(ctx,id,revision,sheetName,offset,limit);
   if(!this.isCurrent(ctx))throw new Error('STALE_OPERATION');
   await this.repo.assertEpoch(ctx);
   return page;
  },signal);
 }
 get attachmentPlannerAvailable(){return this.attachmentAvailable('analytics')&&!this.onlineAllowed&&!this.online.busy&&!this.inferenceBusy&&!this.preparingOffline&&this.inference?.analyticsPlannerAvailable===true;}
 private async withLocalAILease<T>(signal:AbortSignal,work:(signal:AbortSignal)=>Promise<T>):Promise<T>{
  if(signal.aborted||!this.chatAIIdle)throw new Error('BUSY');
  const lease=new AbortController();this.localAILease=lease;
  try{return await work(AbortSignal.any([signal,this.lifetime.signal,lease.signal]));}
  finally{if(this.localAILease===lease)this.localAILease=undefined;}
 }
 planAttachmentCsv(m:DatasetManifest,question:string,signal:AbortSignal){
  if(!this.attachmentPlannerAvailable||!this.inference)throw new Error('MODEL_UNAVAILABLE');
  const inference=this.inference;
  return this.withLocalAILease(signal,combined=>inference.planAnalytics(m,question,combined));
 }
 queryAttachmentCsv(m:DatasetManifest,q:unknown,signal:AbortSignal){return this.run('retrieve',c=>this.attachments.csvQuery(c,m,q),signal);}
 async resolveAnalyticsExportReceipt(result:AnalyticsResult,signal?:AbortSignal):Promise<AnalyticsExportReceipt|null>{
  if(this.lifetime.signal.aborted||signal?.aborted)return null;
  try{return await this.run('retrieve',ctx=>this.attachments.analytics.resolveExportReceipt(ctx,result),signal);}
  catch{return null;}
 }
 async exportAttachmentCsv(
  result:AnalyticsResult,
  approve:(review:AnalyticsCsvExportReview)=>Promise<boolean>|boolean,
  signal:AbortSignal,
 ):Promise<DispatchOutcome>{
  if(signal.aborted||this.lifetime.signal.aborted)return {status:'cancelled',potentiallySent:false};
  if(!this.attachmentAvailable('analytics')||!this.onlineAllowed)return {status:'denied',potentiallySent:false};
  let resolvedResult=result;
  let receipt=await this.resolveAnalyticsExportReceipt(resolvedResult,signal);
  if(!receipt&&this.chatAnalytics){
   const matchesChatResult=Array.from(this.chatAnalytics.results.values()).some(r=>r===result);
   if(matchesChatResult){
    try{
     resolvedResult=await this.queryAttachmentCsv(result.manifest,result.query,signal);
     receipt=await this.resolveAnalyticsExportReceipt(resolvedResult,signal);
    }catch{receipt=null;}
   }
  }
  if(!receipt)return {status:'denied',potentiallySent:false};
  try{
   const eligible=await this.run('retrieve',async ctx=>{
    const row=await this.repo.read(ctx,receipt.source.id);
    if(!row||row.metadata.revision!==receipt.source.revision||
     row.metadata.policy.version!==receipt.policyVersion||row.payload.hash!==receipt.datasetHash)return false;
    return allowsTransfer({
     operation:'file-export',
     policy:row.metadata.policy,
     secret:false,
     scope:{strict:this.strictState,vaultUnlocked:false,chatLocalOnly:true,humanConfirmed:true,
      publicReviewed:false,capabilityVerified:true,ciphertextVerified:false,ciphertextOptIn:false},
     encrypted:false,
    });
   },signal);
   if(!eligible)return {status:'denied',potentiallySent:false};
   return await this.online.sync.exportDerivedAnalytics(
    receipt,
    approve,
    ()=>!this.lifetime.signal.aborted&&this.onlineAllowed&&this.attachmentAvailable('analytics'),
    AbortSignal.any([signal,this.lifetime.signal]),
   );
  }catch{
   return {status:'denied',potentiallySent:false};
  }
 }
 analyzeAttachmentImage(id:string,rev:number,mime:'image/png'|'image/jpeg',prompt:string,signal:AbortSignal){
  if(!this.attachmentAvailable('image')||!this.inference)throw new Error('MODEL_UNAVAILABLE');
  const inference=this.inference;
  return this.withLocalAILease(signal,combined=>inference.image(id,rev,mime,prompt,combined));
 }
 async list(){return this.run('retrieve',ctx=>this.repo.scanLocal(ctx));}
 async search(input:unknown){return this.run('retrieve',ctx=>new SearchService(this.repo,
  canUse('fts',this.ftsCapability(),true)?this.persistent(ctx):undefined).search(ctx,input));}
 async read(id:string){return this.run('retrieve',ctx=>this.repo.read(ctx,id));}
 async edit(id:string,expected:number,input:{title:string;tags:string[];fields:unknown}){
  const receipt=await this.run('mutate',async ctx=>{
   const current=await this.repo.read(ctx,id);
   if(!current||current.metadata.revision!==expected||current.metadata.kind==='chat')throw new Error('CONFLICT');
   const next:NormalRecord=normalRecord.parse({...current,metadata:{...current.metadata,revision:expected+1,updatedAt:new Date().toISOString()},
    payload:{...current.payload,...input}});
   return this.repo.save(ctx,next,expected);
  });
  this.changed();const index=await this.indexSaved(id,receipt.revision);
  return {receipt,index,cleanup:await this.cleanup(receipt.operationId)};
 }
 async changePolicy(id:string,expected:number,expectedPolicyVersion:number,next:NormalPermission,review:PolicyChangeReview){
  const reviewed=Object.freeze({...review}),target=Object.freeze({...next});
  if(reviewed.confirmed!==true)throw new Error('POLICY_DENIED');
  const receipt=await this.run('mutate',async ctx=>{
   this.policyReviews.set(ctx.operationId,reviewed);
   try{return await this.repo.changeNormalPolicy(ctx,id,expected,expectedPolicyVersion,target,true);}
   finally{this.policyReviews.delete(ctx.operationId);}
  });
  this.changed();const index=await this.indexSaved(id,receipt.revision);
  return {receipt,index,cleanup:await this.cleanup(receipt.operationId)};
 }
 async delete(id:string,expected:number){
  const receipt=await this.run('mutate',ctx=>this.repo.fenceDelete(ctx,id,expected));
  this.changed();
  return {...receipt,cleanup:await this.cleanup(receipt.operationId)};
 }
 async recoverStartup(){
  const cleanup=await this.recoverCleanup();
  const staged=await this.db.blobManifest.where('profileId').equals(this.profileId).filter(row=>row.partition==='NORMAL'&&row.state==='STAGED').limit(32).toArray();
  for(const row of staged){
   try{await this.run('mutate',ctx=>recoverNormalBlob(this.db,ctx,row.id,this.isCurrent));}
   catch{/* Retain the durable stage for the next recovery attempt. */}
  }
  const blobPending=await this.db.blobManifest.where('profileId').equals(this.profileId).filter(row=>row.partition==='NORMAL'&&row.state==='STAGED').count();
  const index=await this.repairIndex();
  return {cleanupPending:cleanup.pending,blobPending,indexPartial:index.partial};
 }
 async recoverCleanup(){
  const journals=await this.db.mutationJournal.where('profileId').equals(this.profileId).filter(row=>(row.kind==='delete'||row.kind==='edit')&&row.state==='FENCED').limit(32).toArray();
  for(const row of journals)await this.cleanup(row.operationId);
  const pending=await this.db.mutationJournal.where('profileId').equals(this.profileId).filter(row=>(row.kind==='delete'||row.kind==='edit')&&row.state==='FENCED').count();
  return {pending};
 }
 async repairIndex(){
  return this.run('retrieve',async ctx=>{
   const resumable=await this.ingestion.recoverPending(ctx);
   for(const item of resumable)await ingestSavedText(this.repo,this.ingestion,this.index,ctx,item.id,item.revision).catch(()=>{});
   const repair=await reconcileIndex(this.db,this.repo,ctx);
   const dirty=await this.db.dirty.where('profileId').equals(ctx.profileId).limit(32).toArray();
   for(const row of dirty)await indexRecord(this.repo,this.index,ctx,row.id).catch(()=>{});
   const remaining=await this.db.dirty.where('profileId').equals(ctx.profileId).count();
   const ingestionPending=await this.ingestion.pendingCount(ctx);
   let persistentPending=false;
   if(canUse('fts',this.ftsCapability(),true)){
    const persistent=this.persistent(ctx);
    try{
     if(!await persistent.cleanup(ctx))throw new Error('INDEX_CLEANUP_PENDING');
     await persistent.rebuild(ctx);
     if(!await persistent.cleanup(ctx))persistentPending=true;
    }catch{await this.repo.assertEpoch(ctx);persistentPending=true;}
   }
   await this.repo.assertEpoch(ctx);
   return {...repair,partial:repair.partial||remaining>0||ingestionPending>0||persistentPending};
  });
 }
 get cloudAggregateAvailable(){return this.online.cloudAggregateAvailable;}
 get cloudMediaAvailable(){return this.online.cloudMediaAvailable;}
 get cloudGroundingAvailable(){return this.online.cloudAvailable&&!!this.release?.inference?.cloud?.web;}
 get cloudAIAvailable(){return this.online.cloudAvailable;}
 get verifiedCloudModels():readonly string[]{
  return readServerCloudModels().models;
 }
 get serverDefaultCloudModel():string{
  return readServerCloudModels().defaultModel;
 }
 get configRefreshAvailable(){return this.online.configRefreshAvailable;}
 get exportActive(){return this.online.backupActive;}
 beginExportSession(confirmed:boolean){
  if(!confirmed||!this.attachmentAvailable('analytics'))throw new Error('POLICY_DENIED');
  return this.openOnline('export',this.lifetime.signal,signal=>this.online.beginBackupSession(confirmed,signal));
 }
 endExportSession(){return this.online.endBackupSession();}
 refreshRoutingConfig(signal:AbortSignal){return this.openOnline('inference',signal,combined=>this.online.refreshRoutingConfig(combined));}
 async prepareCloudAI(thread:string,expected:number,text:string,mode:ComposerMode,signal:AbortSignal,media?:import('../ai/media-capability').CloudMediaSelection,aggregate?:import('../ai/cloud-aggregate-session').AggregateSelection,parentId?:string|null,regenerateUserId?:string,grounding?:import('../ai/public-web-tools').GroundingSelection,preferredModel?:string,chatOptions?:{readonly useWorkspaceData?:boolean;readonly visualTools?:import('../ai/chat-tools-synthesizer').VisualToolSelection}){
  if(grounding&&(mode!=='cloud-only'||media||aggregate||parentId!==undefined||regenerateUserId!==undefined))throw new Error('POLICY_DENIED');
  const web=grounding?{feature:grounding.feature,urls:[...grounding.urls]}:undefined;
  return this.openOnline('inference',signal,async combined=>{
   const row=await this.run('retrieve',ctx=>this.repo.read(ctx,thread),combined);
   if(!row||row.metadata.kind!=='chat'||row.metadata.revision!==expected||combined.aborted)throw new Error('STALE_OPERATION');
   const turns=threadSchema.parse(row.payload.fields).turns;
   if(parentId!==undefined&&parentId!==null&&!turns.some(turn=>turn.id===parentId))throw new Error('STALE_OPERATION');
   if(regenerateUserId!==undefined){
    const user=turns.find(turn=>turn.id===regenerateUserId);
    if(!user||user.role!=='user'||user.text!==text||user.parentId!==parentId||aggregate||media)throw new Error('STALE_OPERATION');
   }
   return this.online.prepareInference(thread,expected,text,mode,combined,this.inference?.device,media,aggregate,parentId,regenerateUserId,web,preferredModel,chatOptions);
  });
 }
 aggregateProposal(id:string){return this.online.aggregateProposal(id);}
 aggregateSend(id:string){return this.online.aggregateSend(id);}
 editPublicQuestion(text:string){return this.online.editPublicQuestion(text);}
 reviewPublicQuestion(){return this.online.reviewPublicQuestion();}
 preparePreferredAI(){return this.online.preparePreferredInference();}
 approveCloudAI(id:string){return this.online.approveInference(id);}
 async sendCloudAI(id:string,onChunk?:(value:string)=>void){let trace:ExecutionTrace|undefined;const receipt=await this.online.sendInference(id,onChunk,value=>{trace=value;});this.trace=trace?{id:receipt.id,revision:receipt.revision,value:trace}:undefined;this.changed();await this.indexSaved(receipt.id,receipt.revision);await this.cleanup(receipt.operationId);return receipt;}
 /** Display-only channel: no chat receipt, indexing, synthesis or persistence. */
 sendGroundingAI(id:string){return this.online.sendGrounding(id);}
 readGroundingAI(){return this.online.readGrounding();}
 async cancelCloudAI(){
   const opening=this.onlineOpening;
   if(opening?.kind==='inference'){opening.lease.abort();await opening.settled;}
   return this.online.endInference();
  }
 /** Inspects whether sending a prompt to Cloud AI touches Protected Vault, private records, or sensitive tokens. */
 async inspectCloudSendRequirement(
  question:string,
  threadId?:string,
  extraOmissions:readonly string[]=[],
  excludedSourceIds:readonly string[]=[],
  signal?:AbortSignal,
 ):Promise<CloudSendGateResult>{
  if(signal?.aborted||this.lifetime.signal.aborted)throw new Error('CANCELLED');
  const trimmedQuestion=question.trim();
  const promptIsPublic=publicQuestion(trimmedQuestion,extraOmissions);
  const [normalScan,vaultItems]=await Promise.all([
   this.list(),
   this.vault?this.vault.readUnlockedForLocalAI(signal).catch(()=>[]):Promise.resolve([]),
  ]);
  if(signal?.aborted||this.lifetime.signal.aborted)throw new Error('CANCELLED');

  const genericGateIgnore=new Set([
   'new','chat','quick','make','create','build','draw','generate','chart','charts','graph','graphs','plot','plots',
   'table','tables','diagram','diagrams','workflow','workflows','metric','metrics','compare','comparison','using',
  ]);
  const terms=extractSearchTerms(trimmedQuestion).filter(
   t=>!genericGateIgnore.has(t)&&(t.length>=3||/^[a-z]\d+$|^\d{2,}$/i.test(t)),
  );
  const escapeTerm=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
  const matchesWordPrefix=(haystack:string,term:string)=>
   new RegExp(`(?:^|[^\\p{L}\\p{M}\\p{N}_])${escapeTerm(term)}`,'iu').test(haystack);
  const explicitWorkspaceCue=/\b(my|our|vault|protected|private|local|saved|workspace|secrets?)\b/i.test(trimmedQuestion)
   ||/\b(list|show|summarize|find)\s+(all|every)\b/i.test(trimmedQuestion);
  const privateOnlyCue=/\b(vault|protected|private|secrets?)\b/i.test(trimmedQuestion);
  const approvedOnlyCue=/\b(approved|public)\b/i.test(trimmedQuestion)&&!privateOnlyCue;
  const listIntent=explicitWorkspaceCue&&hasWorkspaceListIntent(trimmedQuestion);
  const vaultCue=/\b(vault|protected|secrets?)\b/i.test(trimmedQuestion);

  let matchedApprovedCount=0;
  const protectedMatches:ProtectedMatchItem[]=[];
  const buildExcerpt=(text:string)=>{
   const compact=text.replace(/\s+/g,' ').trim();
   return compact.slice(0,360);
  };

  for(const row of normalScan.records){
   const meta=row.metadata;
   if(meta.id===threadId||meta.state!=='active')continue;
   if(meta.kind==='chat'){
    const parsedChat=threadSchema.safeParse(row.payload.fields);
    if(!parsedChat.success||parsedChat.data.turns.length===0)continue;
   }
   const norm=normalizedSourceText(row,{});
   const titleLower=row.payload.title.normalize('NFC').toLocaleLowerCase('und');
   const tagsLower=row.payload.tags.join(' ').normalize('NFC').toLocaleLowerCase('und');
   const fields=row.payload.fields as Record<string,unknown>;
   const fieldBits:string[]=[];
   for(const key of ['subject','predicate','value','name','email','phone','vendor','status'] as const){
    const val=fields[key];
    if(typeof val==='string'&&val)fieldBits.push(val);
   }
   const bodyText=[norm??'',...fieldBits].filter(Boolean).join(' ');
   const bodyLower=bodyText.normalize('NFC').toLocaleLowerCase('und');
   const kindSynonyms=KIND_SYNONYMS[meta.kind]??[meta.kind];
   const kindOnlyMatch=explicitWorkspaceCue&&kindSynonyms.some(syn=>terms.includes(syn));
   const contentTermMatch=terms.some(term=>
    !kindSynonyms.includes(term)&&(matchesWordPrefix(titleLower,term)||matchesWordPrefix(tagsLower,term)||matchesWordPrefix(bodyLower,term))
   );
   const termMatched=contentTermMatch||kindOnlyMatch;
   if(!termMatched&&!listIntent)continue;

   const egress=meta.policy.egress;
   if(egress==='APPROVED_CLOUD'){
    matchedApprovedCount++;
    continue;
   }
   if(egress==='NEVER'||egress==='CIPHERTEXT_ONLY'){
    if(approvedOnlyCue&&!contentTermMatch)continue;
    const originalExcerpt=buildExcerpt(bodyText||row.payload.title);
    const redacted=redactSensitiveText(originalExcerpt,extraOmissions);
    protectedMatches.push({
     id:meta.id,
     title:row.payload.title||'Untitled record',
     tier:egress==='CIPHERTEXT_ONLY'?'ENCRYPTED_SYNC':'DEVICE_ONLY',
     originalExcerpt,
     sanitizedExcerpt:redacted.redacted,
     removedFindings:redacted.findings,
    });
   }
  }

  for(const v of vaultItems){
   const titleLower=v.title.normalize('NFC').toLocaleLowerCase('und');
   const bodyLower=v.text.normalize('NFC').toLocaleLowerCase('und');
   const kindSynonyms=KIND_SYNONYMS[v.kind]??[v.kind];
   const kindOnlyMatch=explicitWorkspaceCue&&kindSynonyms.some(syn=>terms.includes(syn));
   const contentTermMatch=terms.some(term=>
    !kindSynonyms.includes(term)&&(matchesWordPrefix(titleLower,term)||matchesWordPrefix(bodyLower,term))
   );
   const termMatched=contentTermMatch||kindOnlyMatch;
   if(!termMatched&&!listIntent&&!vaultCue)continue;
   if(approvedOnlyCue&&!contentTermMatch&&!vaultCue)continue;

   const originalExcerpt=buildExcerpt(v.text||v.title);
   const redacted=redactSensitiveText(originalExcerpt,extraOmissions);
   protectedMatches.push({
    id:v.id,
    title:v.title||'Protected Vault record',
    tier:'VAULT',
    originalExcerpt,
    sanitizedExcerpt:redacted.redacted,
    removedFindings:redacted.findings,
   });
  }

  if(!promptIsPublic){
   const promptRedaction=redactSensitiveText(trimmedQuestion,extraOmissions);
   protectedMatches.push({
    id:'prompt:sensitive',
    title:'Sensitive prompt content',
    tier:'PROMPT_SENSITIVE',
    originalExcerpt:buildExcerpt(trimmedQuestion),
    sanitizedExcerpt:promptRedaction.redacted,
    removedFindings:promptRedaction.findings.length>0?promptRedaction.findings:['sensitive-input'],
   });
  }

  if(protectedMatches.length===0&&promptIsPublic){
   return {
    requiresConfirm:false,
    reason:'none',
    matchedApprovedCount,
    protectedMatches:[],
    sanitizedPrompt:trimmedQuestion,
    removedSummary:[],
    usedOnDeviceAI:false,
   };
  }

  const reason:CloudSendGateResult['reason']=protectedMatches.some(m=>m.tier==='VAULT')
   ?'vault-protected'
   :protectedMatches.some(m=>m.tier==='DEVICE_ONLY'||m.tier==='ENCRYPTED_SYNC')
    ?'private-record'
    :'sensitive-prompt';

  const removedSet=new Set<string>();
  for(const finding of redactSensitiveText(trimmedQuestion,extraOmissions).findings){
   removedSet.add(finding);
  }
  for(const match of protectedMatches){
   for(const finding of match.removedFindings){
    removedSet.add(finding);
   }
  }

  const canUseDevice=Boolean(this.inference?.device.enabled&&this.nativeAiReady&&!this.onlineAllowed&&this.chatAIIdle);
  const refined=canUseDevice&&this.inference
   ?await this.withLocalAILease(signal??new AbortController().signal,combined=>
    refineSanitizedPromptWithLocalAI({
     question:trimmedQuestion,
     matches:protectedMatches,
     excludedIds:excludedSourceIds,
     extraOmissions,
     device:this.inference!.device,
     runtime:this.online.inferenceRuntime(),
     signal:combined,
    })
   ).catch(()=>({
    sanitizedPrompt:buildSanitizedCloudPrompt(trimmedQuestion,protectedMatches,excludedSourceIds,extraOmissions),
    usedOnDeviceAI:false,
   }))
   :{
    sanitizedPrompt:buildSanitizedCloudPrompt(trimmedQuestion,protectedMatches,excludedSourceIds,extraOmissions),
    usedOnDeviceAI:false,
   };

  return {
   requiresConfirm:true,
   reason,
   matchedApprovedCount,
   protectedMatches,
   sanitizedPrompt:refined.sanitizedPrompt,
   removedSummary:[...removedSet],
   usedOnDeviceAI:refined.usedOnDeviceAI,
  };
 }
 /** Sends a Cloud AI message directly when no protected/private gate confirmation is needed, or after confirmation. */
 async sendDirectCloudChat(
  thread:string,
  expected:number,
  question:string,
  mode:ComposerMode,
  signal:AbortSignal,
  onChunk?:(value:string)=>void,
  options?:{
   confirmedSanitized?:boolean;
   parentId?:string|null;
   regenerateUserId?:string;
   preferredModel?:string;
   useWorkspaceData?:boolean;
   visualTools?:import('../ai/chat-tools-synthesizer').VisualToolSelection;
   attachments?:{readonly files:readonly File[];readonly scanMode?:'none'|'scan'|undefined}|undefined;
   skipGate?:boolean|undefined;
  },
 ):Promise<ReceiptRow>{
  const cloudMediaMimes=new Set(['image/jpeg','image/png','application/pdf','audio/wav','video/mp4']);
  const binaryFiles:File[]=[];
  const textDocs:Array<{name:string;text:string}>=[];
  for(const file of options?.attachments?.files??[]){
   if(signal.aborted||this.lifetime.signal.aborted)throw new Error('CANCELLED');
   if(cloudMediaMimes.has(file.type)){
    if(file.size>MAX_INLINE)throw new Error('QUOTA');
    if(file.size<1)throw new Error('INVALID_INPUT');
    binaryFiles.push(file);
   }else{
    const content=(await file.text()).slice(0,12000);
    if(signal.aborted||this.lifetime.signal.aborted)throw new Error('CANCELLED');
    textDocs.push({name:file.name||'document.txt',text:content});
   }
  }
  const scanMode=options?.attachments?.scanMode;
  let effectiveQuestion=question;
  if(textDocs.length>0){
   if(scanMode==='scan'){
    const questionRedacted=redactSensitiveText(question);
    const docMatches:ProtectedMatchItem[]=[];
    const scannedSections:string[]=[];
    for(const doc of textDocs){
     const docRedacted=redactSensitiveText(doc.text);
     docMatches.push({
      id:`attachment:${doc.name}`,
      title:doc.name,
      tier:'DEVICE_ONLY',
      originalExcerpt:doc.text,
      sanitizedExcerpt:docRedacted.redacted,
      removedFindings:docRedacted.findings,
     });
     scannedSections.push(`[Attached Document: ${doc.name}]\n${docRedacted.redacted}`);
    }
    const deterministicCombined=[questionRedacted.redacted,...scannedSections].filter(Boolean).join('\n\n');
    if(this.nativeAiReady&&this.inference?.device.enabled&&!this.onlineAllowed&&this.chatAIIdle){
     try{
      const refined=await this.withLocalAILease(signal,combined=>
       refineSanitizedPromptWithLocalAI({
        question:questionRedacted.redacted,
        matches:docMatches,
        excludedIds:[],
        extraOmissions:[],
        device:this.inference!.device,
        runtime:this.online.inferenceRuntime(),
        signal:combined,
       })
      );
      effectiveQuestion=refined.usedOnDeviceAI&&refined.sanitizedPrompt.trim()
       ?refined.sanitizedPrompt
       :deterministicCombined;
     }catch{
      if(signal.aborted||this.lifetime.signal.aborted)throw new Error('CANCELLED');
      effectiveQuestion=deterministicCombined;
     }
    }else{
     effectiveQuestion=deterministicCombined;
    }
   }else{
    const docBlocks=textDocs.map(doc=>`[Attached Document: ${doc.name}]\n${doc.text}`);
    effectiveQuestion=[question,...docBlocks].filter(Boolean).join('\n\n');
   }
  }
  const skipGate=Boolean(options?.confirmedSanitized||options?.skipGate||scanMode==='none');
  if(!skipGate){
   const gate=await this.inspectCloudSendRequirement(effectiveQuestion,thread,[],[],signal);
   if(gate.requiresConfirm){
    throw new Error('CONFIRM_REQUIRED');
   }
  }
  if(!publicQuestion(effectiveQuestion,[])){
   effectiveQuestion=redactSensitiveText(effectiveQuestion).redacted;
  }
  if(effectiveQuestion.length>CHAT_PROMPT_LIMIT){
   effectiveQuestion=effectiveQuestion.slice(0,CHAT_PROMPT_LIMIT);
  }
  const effectiveMode:ComposerMode=options?.confirmedSanitized&&mode==='sanitize-cloud'?'cloud-only':mode;
  const media:CloudMediaSelection|undefined=binaryFiles.length>0?{files:binaryFiles,publicConfirmed:true}:undefined;
  let sent=false;
  try{
   const preview=await this.prepareCloudAI(
    thread,
    expected,
    effectiveQuestion,
    binaryFiles.length>0?'cloud-only':effectiveMode,
    signal,
    media,
    undefined,
    options?.parentId,
    options?.regenerateUserId,
    undefined,
    options?.preferredModel,
    {
     ...(options?.useWorkspaceData===undefined?{}:{useWorkspaceData:options.useWorkspaceData}),
     ...(options?.visualTools===undefined?{}:{visualTools:options.visualTools}),
    },
   );
   if(preview.kind!=='review'){
    throw new Error('POLICY_DENIED');
   }
   if(preview.prepareRequired){
    await this.preparePreferredAI();
   }
   const ok=await this.approveCloudAI(preview.value.id);
   if(!ok){
    throw new Error('POLICY_DENIED');
   }
   sent=true;
   return await this.sendCloudAI(preview.value.id,onChunk);
  }catch(error){
   if(!sent){
    await this.cancelCloudAI().catch(()=>{});
   }
   throw error;
  }
 }
 get modelDownloadAvailable(){return this.online.modelSetupAvailable;}
 async openModelSetup(signal:AbortSignal){
  return this.openOnline('inference',signal,combined=>this.online.openModelSetup(combined));
 }
 async downloadDevice(signal:AbortSignal,progress:(n:number)=>void){
  if(!this.inference)throw new Error('MODEL_UNAVAILABLE');
  return this.online.downloadDevice(this.inference.device,AbortSignal.any([signal,this.lifetime.signal]),progress);
 }
 get aiAvailable(){return this.inference?.device.enabled===true;}
 get localSynthesisAvailable(){return !!this.inference;}
 get aiState(){return this.inference?.device.state??'unavailable';}
 get liveAvailable(){return this.online.liveAvailable;}
 liveSubscribe=(listener:()=>void)=>this.online.liveSubscribe(listener);
 liveSnapshot=()=>this.online.liveSnapshot();
 requestLiveConsent(){if(this.inferenceBusy||this.online.busy||this.onlineAllowed||this.preparingOffline||this.vaultOpening||this.vault?.busy||this.vault?.snapshot().unlocked)throw new Error('BUSY');this.online.requestLiveConsent();}
 cancelLiveConsent(){this.online.cancelLiveConsent();}
 confirmLiveSession(confirmed:boolean,signal:AbortSignal){return this.openOnline('live',signal,combined=>this.online.confirmLiveSession(confirmed,combined));}
 toggleLiveMic(enabled:boolean){return this.online.toggleLiveMic(enabled);}
 stopLiveSession(){return this.online.stopLiveSession();}
 get deviceSupported(){return hasLocalLanguageModelApi();}
 get deviceReadiness():DeviceState|'unsupported'{return hasLocalLanguageModelApi()?this.aiState:'unsupported';}
 async prepareAI(signal:AbortSignal,progress:(n:number)=>void){
  const inference=this.inference;
  if(!inference)throw new Error('MODEL_UNAVAILABLE');
  return this.withLocalAILease(signal,combined=>inference.device.prepare(combined,progress));
 }
 async answerChat(
  thread:string,
  expected:number,
  text:string,
  signal:AbortSignal,
  tools:boolean,
  onChunk?:(value:string)=>void,
  parentId?:string|null,
  regenerateUserId?:string,
  options?:{
   readonly useWorkspaceData?:boolean;
   readonly visualTools?:import('../ai/chat-tools-synthesizer').VisualToolSelection;
   readonly attachments?:readonly File[];
  },
 ):Promise<LocalAnswer>{
  const inference=this.inference;
  if(!inference)throw new Error('MODEL_UNAVAILABLE');
  let effectiveText=text;
  if(options?.attachments?.length){
   const docBlocks:string[]=[];
   for(const file of options.attachments){
    if(signal.aborted||this.lifetime.signal.aborted)throw new Error('CANCELLED');
    if(file.type.startsWith('text/')||/\.(txt|md|csv|json|ts|tsx|js|jsx|py|yml|yaml|xml|log)$/i.test(file.name)){
     const content=(await file.text()).slice(0,12000);
     if(signal.aborted||this.lifetime.signal.aborted)throw new Error('CANCELLED');
     docBlocks.push(`[Attached Document: ${file.name}]\n${content}`);
    }else{
     docBlocks.push(`[Attached File: ${file.name} (${file.type||'binary'}, ${file.size} bytes)]`);
    }
   }
   effectiveText=[text,...docBlocks].filter(Boolean).join('\n\n');
   if(effectiveText.length>CHAT_PROMPT_LIMIT){
    effectiveText=effectiveText.slice(0,CHAT_PROMPT_LIMIT);
   }
  }
  return this.withLocalAILease(signal,async combined=>{
   try{
    if(regenerateUserId!==undefined){
     const row=await this.run('retrieve',ctx=>this.repo.read(ctx,thread),combined);
     const user=row?.metadata.kind==='chat'&&row.metadata.revision===expected?threadSchema.parse(row.payload.fields).turns.find(t=>t.id===regenerateUserId):undefined;
     if(!user||user.role!=='user'||user.text!==text||user.parentId!==parentId)throw new Error('STALE_OPERATION');
    }
    const answer=await inference.answer(thread,expected,effectiveText,combined,tools,onChunk,parentId,{
     ...(options?.useWorkspaceData===undefined?{}:{useWorkspaceData:options.useWorkspaceData}),
     ...(options?.visualTools===undefined?{}:{visualTools:options.visualTools}),
    });
    if(combined.aborted||await readEpoch(this.db)!==answer.epoch||combined.aborted)throw new Error('STALE_OPERATION');
    // A pending mutation remains inert; saving the conversation would advance its epoch.
    if(answer.proposal){this.analyticsHandoff.clearAll();return answer;}
    const receipt=await this.run('mutate',async ctx=>{
     if(ctx.policyEpoch!==answer.epoch||combined.aborted||await readEpoch(this.db)!==answer.epoch)throw new Error('STALE_OPERATION');
     return appendExchange(this.repo,ctx,thread,expected,text,answer,undefined,parentId,regenerateUserId);
    },combined);
    this.trace=answer.trace?{id:thread,revision:receipt.revision,value:answer.trace}:undefined;
    this.chatAnalytics=answer.analyticsResults?{id:thread,revision:receipt.revision,results:answer.analyticsResults}:undefined;
    this.changed();await this.indexSaved(thread,receipt.revision);await this.cleanup(receipt.operationId);
    return answer;
   }catch(error){
    this.analyticsHandoff.clearAll();
    throw error;
   }
  });
 }
 async confirmAI(id:string,digest:string){
  if(!this.inference)throw new Error('POLICY_DENIED');
  const result=await this.inference.confirm(id,digest);this.changed();return result;
 }
 cancelAI(){this.analyticsHandoff.clearAll();this.localAILease?.abort();this.inference?.stop();void this.cancelCloudAI().catch(()=>{});}
 readAnalyticsHandoff(operationId:string,handle:string,revision:number,policyEpoch?:number):AnalyticsResult|null{
  if(this.lifetime.signal.aborted)return null;
  return this.analyticsHandoff.read(operationId,handle,revision,{profileId:this.profileId,...(policyEpoch!==undefined?{policyEpoch}:{})});
 }
 consumeAnalyticsHandoff(operationId:string,policyEpoch?:number):ReadonlyMap<string,CapturedAnalyticsEntry>{
  if(this.lifetime.signal.aborted)return new Map();
  return this.analyticsHandoff.completeOperation(operationId,{profileId:this.profileId,...(policyEpoch!==undefined?{policyEpoch}:{})});
 }
 clearAnalyticsHandoff(operationId?:string):void{
  if(operationId!==undefined)this.analyticsHandoff.clearOperation(operationId);else this.analyticsHandoff.clearAll();
 }
 get markdownEditorNonce(){const editor=this.release?.markdownEditor;return editor?.current()===true?editor.styleNonce()||null:null;}
 get localSpeechAvailable(){return !this.onlineAllowed&&!this.online.busy&&this.release?.localSpeech?.current()===true&&!this.vault?.snapshot().unlocked;}
 get localLanguageAvailable(){return !this.onlineAllowed&&!this.online.busy&&this.release?.localLanguage?.current()===true&&!this.vault?.snapshot().unlocked;}
 private async localTool<T>(id:string,revision:number,signal:AbortSignal,work:(current:()=>boolean,signal:AbortSignal,row:NormalRecord)=>Promise<T>){
  return this.withLocalAILease(signal,operationSignal=>this.run('retrieve',async ctx=>{
   const row=await this.repo.read(ctx,id);if(!row||row.metadata.revision!==revision||!['chat','note'].includes(row.metadata.kind))throw new Error('STALE_OPERATION');
   const lease=new AbortController(),combined=AbortSignal.any([ctx.signal,operationSignal,lease.signal]);
   const current=()=>this.isCurrent(ctx)&&!combined.aborted&&!this.onlineAllowed&&!this.online.busy&&!this.vault?.snapshot().unlocked;
   const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('vaultlens:policy-invalidated'):undefined;
   if(channel)channel.onmessage=()=>lease.abort();
   const timer=setInterval(()=>{if(!current())lease.abort();else void this.repo.assertEpoch(ctx).catch(()=>lease.abort());},100);
   try{await this.repo.assertEpoch(ctx);if(!current())throw new Error('POLICY_DENIED');const result=await work(current,combined,row);await this.repo.assertEpoch(ctx);if(!current())throw new Error('STALE_OPERATION');return result;}
   finally{clearInterval(timer);channel?.close();lease.abort();}
  },operationSignal));
 }
 async dictateDraft(id:string,revision:number,locale:string,signal:AbortSignal){
  const authority=this.release?.localSpeech;if(!authority||!this.localSpeechAvailable)throw new Error('MODEL_UNAVAILABLE');
  const runDictation=async(current:()=>boolean,lease:AbortSignal)=>{
   const parts:string[]=[];
   await dictateLocal(locale,{current:()=>current()&&authority.current(),recognitionVerified:l=>authority.recognitionVerified(l),voiceVerified:voice=>authority.voiceVerified(voice)},lease,text=>parts.push(text));
   return parts.join(' ');
  };
  if(!id){
   return this.withLocalAILease(signal,async operationSignal=>{
    const lease=new AbortController(),combined=AbortSignal.any([operationSignal,lease.signal]);
    const current=()=>!this.lifetime.signal.aborted&&!combined.aborted&&!this.onlineAllowed&&!this.online.busy&&!this.vault?.snapshot().unlocked;
    const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('vaultlens:policy-invalidated'):undefined;
    if(channel)channel.onmessage=()=>lease.abort();
    const timer=setInterval(()=>{if(!current())lease.abort();},100);
    try{
     if(!current())throw new Error('POLICY_DENIED');
     const result=await runDictation(current,combined);
     if(!current())throw new Error('STALE_OPERATION');
     return result;
    }finally{
     clearInterval(timer);channel?.close();lease.abort();
    }
   });
  }
  return this.localTool(id,revision,signal,runDictation);
 }
 async readResponse(id:string,revision:number,turnId:string,locale:string,signal:AbortSignal){
  const authority=this.release?.localSpeech;if(!authority||!this.localSpeechAvailable)throw new Error('MODEL_UNAVAILABLE');
  return this.localTool(id,revision,signal,async(current,lease,row)=>{
   if(row.metadata.kind!=='chat')throw new Error('STALE_OPERATION');
   const turn=threadSchema.parse(row.payload.fields).turns.find(t=>t.id===turnId&&t.role==='assistant'&&t.status==='complete');if(!turn)throw new Error('STALE_OPERATION');
   await readLocal(turn.text,locale,{current:()=>current()&&authority.current(),recognitionVerified:locale=>authority.recognitionVerified(locale),voiceVerified:voice=>authority.voiceVerified(voice)},lease);
  });
 }
 async languageDraft(id:string,revision:number,action:LanguageAction,text:string,signal:AbortSignal){
  const authority=this.release?.localLanguage;if(!authority||!this.localLanguageAvailable)throw new Error('MODEL_UNAVAILABLE');
  return this.localTool(id,revision,signal,(current,lease,row)=>{
   if(row.metadata.kind!=='chat')throw new Error('STALE_OPERATION');
   return runLocalLanguage(action,text,{current:()=>current()&&authority.current(),verified:action=>authority.verified(action)},lease);
  });
 }
 async resolveChatSource(thread:string,revision:number,turn:string,ref:unknown,signal:AbortSignal){
  return this.run('retrieve',ctx=>resolveChatSource(this.repo,ctx,thread,revision,turn,ref),signal);
 }
 async saveCompletedNote(thread:string,revision:number,turn:string,title:string,text:string,confirmed:boolean,signal:AbortSignal){
  const receipt=await this.run('capture',ctx=>saveCompletedNote(this.repo,ctx,thread,revision,turn,title,text,confirmed),signal);
  this.changed();return {receipt,index:await this.indexSaved(receipt.id,receipt.revision)};
 }
 async renameChat(id:string,expected:number,title:string){
  if(!title.trim()||title.length>256)throw new Error('INVALID_INPUT');
  const receipt=await this.run('mutate',async ctx=>{
   const row=await this.repo.read(ctx,id);
   if(!row||row.metadata.kind!=='chat'||row.metadata.revision!==expected)throw new Error('CONFLICT');
   return this.repo.save(ctx,normalRecord.parse({...row,metadata:{...row.metadata,revision:expected+1,updatedAt:new Date().toISOString()},payload:{...row.payload,title}}),expected);
  });
  this.changed();return {receipt,index:await this.indexSaved(id,receipt.revision),cleanup:await this.cleanup(receipt.operationId)};
 }
 async newChat(title:string){
  const receipt=await this.run('capture',ctx=>createThread(this.repo,ctx,title));
  this.changed();return receipt;
 }
 async createChatWithOptions(options?:{title?:string;promptForTitle?:string;firstPrompt?:string;egress?:'NEVER'|'CIPHERTEXT_ONLY'|'APPROVED_CLOUD';egressPolicy?:'NEVER'|'CIPHERTEXT_ONLY'|'APPROVED_CLOUD';policy?:{egress?:'NEVER'|'CIPHERTEXT_ONLY'|'APPROVED_CLOUD';sync?:'NEVER'|'CIPHERTEXT_OPT_IN'};sync?:'NEVER'|'CIPHERTEXT_OPT_IN'}){
  const rawEgress=options?.egress??options?.egressPolicy??options?.policy?.egress??'NEVER';
  const sync=options?.sync??options?.policy?.sync??(rawEgress==='CIPHERTEXT_ONLY'?'CIPHERTEXT_OPT_IN':'NEVER');
  const egress=rawEgress==='NEVER'&&sync==='CIPHERTEXT_OPT_IN'?'CIPHERTEXT_ONLY':rawEgress;
  if(!policy.safeParse({storage:'NORMAL',egress,sync,version:1}).success){
   throw new Error('POLICY_DENIED');
  }
  const seedPrompt=options?.promptForTitle?.trim()||options?.firstPrompt?.trim()||'';
  const resolvedTitle=options?.title?.trim()
   ?options.title.trim().slice(0,256)
   :seedPrompt
    ?deriveSmartTitleSync(seedPrompt,'chat')
    :'New chat';
  const receipt=await this.newChat(resolvedTitle||'New chat');
  if(egress!=='NEVER'||sync!=='NEVER'){
   const changed=await this.changePolicy(
    receipt.id,
    receipt.revision,
    1,
    {egress,sync},
    {confirmed:true,independentPublic:egress==='APPROVED_CLOUD',ciphertextOptIn:sync==='CIPHERTEXT_OPT_IN'},
   );
   return changed.receipt;
  }
  return receipt;
 }
 async suggestTitle(sourceText:string,kind:'chat'|'note'|string='note',signal?:AbortSignal):Promise<string>{
  const normalizedKind:('chat'|'note')=kind==='chat'?'chat':'note';
  const fallback=normalizedKind==='chat'?'New chat':'Quick note';
  if(this.lifetime.signal.aborted||signal?.aborted||!sourceText.trim())return fallback;
  let nextTitle=deriveSmartTitleSync(sourceText,normalizedKind);
  const inference=this.inference;
  if(inference&&this.nativeAiReady&&!this.onlineAllowed&&this.chatAIIdle){
   try{
    const opSignal=signal??new AbortController().signal;
    const refined=await this.withLocalAILease(opSignal,async combined=>{
     const runtime=this.online.inferenceRuntime();
     const inferCtx=await runtime.operation('infer',15000,combined);
     try{
      return await refineTitleWithModel(sourceText,normalizedKind,async(prompt,modelSignal)=>{
       const res=await inference.device.run(inferCtx,prompt,modelSignal,8000);
       if(res.observed!=='ON_DEVICE'||res.blocked||res.finish!=='STOP')throw new Error('MODEL_UNAVAILABLE');
       return res.text;
      },combined);
     }finally{
      runtime.finish(inferCtx);
     }
    });
    if(refined&&!isPlaceholderTitle(refined,normalizedKind))nextTitle=refined;
   }catch{
    // Retain deterministic title when on-device refinement is unavailable or interrupted.
   }
  }
  return nextTitle.trim().slice(0,256)||fallback;
 }
 async autoNameRecord(id:string,expectedRevision:number,sourceText:string,signal?:AbortSignal):Promise<{title:string;revision:number}|null>{
  if(this.lifetime.signal.aborted||signal?.aborted||!sourceText.trim())return null;
  let current:NormalRecord|null=null;
  try{
   current=await this.run('retrieve',ctx=>this.repo.read(ctx,id),signal);
  }catch{
   return null;
  }
  if(!current||current.metadata.revision!==expectedRevision||!['chat','note'].includes(current.metadata.kind))return null;
  const kind=current.metadata.kind as 'chat'|'note';
  if(!isPlaceholderTitle(current.payload.title,kind))return null;
  const boundedTitle=(await this.suggestTitle(sourceText,kind,signal)).trim().slice(0,256);
  if(!boundedTitle||boundedTitle===current.payload.title.trim())return null;
  if(this.lifetime.signal.aborted||signal?.aborted)return null;
  try{
   const receipt=await this.run('mutate',async ctx=>{
    const latest=await this.repo.read(ctx,id);
    if(!latest||latest.metadata.revision!==expectedRevision||latest.metadata.kind!==kind)return null;
    if(!isPlaceholderTitle(latest.payload.title,kind))return null;
    if(boundedTitle===latest.payload.title.trim())return null;
    const nextRecord=normalRecord.parse({
     ...latest,
     metadata:{...latest.metadata,revision:expectedRevision+1,updatedAt:new Date().toISOString()},
     payload:{...latest.payload,title:boundedTitle},
    });
    return this.repo.save(ctx,nextRecord,expectedRevision);
   },signal);
   if(!receipt)return null;
   this.changed();
   await this.indexSaved(id,receipt.revision);
   await this.cleanup(receipt.operationId);
   return {title:boundedTitle,revision:receipt.revision};
  }catch{
   return null;
  }
 }
 async deferCloudReview(threadId:string,expected:number,mode:ComposerMode,selectedTurns:readonly string[]){
  const intent=cloudIntentSchema.parse({version:1,intent:'review-cloud',mode,tier:'NORMAL',selectedTurns});
  return this.run('mutate',async ctx=>{
   const row=await this.repo.read(ctx,threadId);
   if(!row||row.metadata.kind!=='chat'||row.metadata.revision!==expected)throw new Error('STALE_OPERATION');
   const turns=threadSchema.parse(row.payload.fields).turns;
   if(intent.selectedTurns.some(id=>!turns.some(turn=>turn.id===id)))throw new Error('STALE_OPERATION');
   await new CloudDrafts(this.drafts).save(ctx,threadId,expected,intent);
  });
 }
 loadCloudReview(threadId:string,expected:number){return this.run('retrieve',ctx=>new CloudDrafts(this.drafts).load(ctx,threadId,expected));}
 async clearCloudReview(threadId:string,expected:number){return this.run('mutate',async ctx=>{
  const drafts=new CloudDrafts(this.drafts);if(!await drafts.load(ctx,threadId,expected))throw new Error('STALE_OPERATION');
  await drafts.clear(ctx,threadId,expected);
 });}
 async draft(threadId:string,revision:number,text:string){return this.run('mutate',ctx=>this.drafts.save(ctx,threadId,revision,text));}
 async loadDraft(threadId:string,revision:number){return this.run('retrieve',async ctx=>{
  return this.drafts.load(ctx,threadId,revision);
 });}
 async addUserTurn(threadId:string,revision:number,text:string,parentId:string|null,branchId:string){
  const receipt=await this.run('mutate',ctx=>appendTurn(this.repo,ctx,threadId,revision,
   {id:crypto.randomUUID(),parentId,branchId,role:'user',text,status:'complete',evidence:[]}));
  this.changed();const index=await this.indexSaved(threadId,receipt.revision);
  return {receipt,index,cleanup:await this.cleanup(receipt.operationId)};
 }
}
