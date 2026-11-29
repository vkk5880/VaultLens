import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import type {EffectRequest,ScopedEffect} from './scoped-effect';
import {readEpoch} from '../storage/transactions';
import {normalRecord} from '../storage/schema';
import {currentLineage} from '../knowledge/lineage';
import {normalizedSourceText,validateSourceLocator} from '../knowledge/provenance';
import {prepareDerivedAnalyticsCsv} from '../tools/analytics-export';
import type {DerivedAnalyticsCsvReceipt} from '../tools/analytics-export';
import {eligibleSourcesCurrent} from './eligible-retrieval';
import {permits} from './classification';
import type {PolicyScope} from './classification';

export type DerivedAnalyticsExportProof=DerivedAnalyticsCsvReceipt;

/** Group 06 provides canonical encrypted-envelope proof, never a caller-supplied boolean.
 * Group 08 provides actual scoped remote cleanup/metrics authorization and destination proof.
 */
export interface ProtectedEffectAuthority {
 verifySyncInspect?(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;
 verifySyncRead?(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;
 verifyBackupExport?(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;
 verifyCiphertext(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;
 verifyCleanup(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;
 verifyTelemetry(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;
 verifySyncControl?(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;
 verifyAccountSelection?(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;
 verifyDerivedAnalyticsExport?(request:EffectRequest,effect:ScopedEffect):Promise<DerivedAnalyticsExportProof|null>;
}
const scope:PolicyScope=Object.freeze({strict:'ONLINE_ALLOWED',vaultUnlocked:false,chatLocalOnly:true,
 humanConfirmed:true,publicReviewed:false,capabilityVerified:true,ciphertextVerified:false,ciphertextOptIn:false});

/** Caller holds the origin lock and canonical read transaction. Vault ciphertext is never decrypted here. */
export async function authorizeEffectData(db:KnowledgeDb,request:EffectRequest,effect:ScopedEffect,
 protectedAuthority?:ProtectedEffectAuthority):Promise<boolean>{
 try{
  if(await readEpoch(db)!==request.context.policyEpoch||request.context.signal.aborted)return false;
  if(effect.purpose==='sync-inspect')return request.binding.sources.length===0&&await protectedAuthority?.verifySyncInspect?.(request,effect)===true;
  if(effect.purpose==='sync-read')return request.binding.sources.length===0&&await protectedAuthority?.verifySyncRead?.(request,effect)===true;
  if(effect.purpose==='backup-export')return request.binding.sources.length===0&&await protectedAuthority?.verifyBackupExport?.(request,effect)===true;
  if(effect.purpose==='sync-control')return request.binding.sources.length===0&&
   await protectedAuthority?.verifySyncControl?.(request,effect)===true;
  if(effect.purpose==='account-select')return request.binding.sources.length===0&&
   await protectedAuthority?.verifyAccountSelection?.(request,effect)===true;
  if(effect.purpose==='telemetry')return request.binding.sources.length===0&&
   await protectedAuthority?.verifyTelemetry(request,effect)===true;
  if(effect.purpose==='remote-cleanup')return await protectedAuthority?.verifyCleanup(request,effect)===true;
  if(effect.purpose==='sync'||(effect.purpose==='user-transfer'&&'encoding' in effect&&effect.encoding==='ciphertext')){
   // The encrypted repository must validate all sources, current policy, opt-in, bytes and remote namespace.
   return request.binding.sources.length>0&&await protectedAuthority?.verifyCiphertext(request,effect)===true;
  }
  if(effect.purpose!=='user-transfer')return false;
  if(effect.operation==='external-navigation')return request.binding.sources.length===0;
  if(!('content' in effect)||!request.binding.sources.length)return false;
  if('encoding' in effect&&effect.encoding==='derived-analytics-csv'){
   if(effect.operation!=='file-export'||request.binding.sources.length!==1)return false;
   if((await db.settings.get(DEVICE_ONLY))?.value!==false)return false;
   const ref=request.binding.sources[0]!;
   if(ref.profileId!==request.context.profileId)return false;
   if(!await eligibleSourcesCurrent(db,request.context,request.binding.sources))return false;
   const row=await db.normalRecords.get([ref.profileId,ref.id]);
   if(!row||!normalRecord.safeParse(row.value).success||row.value.metadata.state!=='active'||
    row.value.metadata.kind!=='document'||row.value.metadata.revision!==ref.revision||
    row.value.metadata.policy.version!==ref.policyVersion||row.value.payload.hash===null||
    !validateSourceLocator(row.value,ref))return false;
   const effective=await currentLineage(db,row.value.metadata);
   if(!effective||!permits(effective,false,'file-export',scope))return false;
   const proof=await protectedAuthority?.verifyDerivedAnalyticsExport?.(request,effect);
   if(!proof||proof.receiptId!==effect.receiptId||proof.resultDigest!==effect.resultDigest||
    proof.profileId!==request.context.profileId||proof.policyEpoch!==request.context.policyEpoch||
    proof.source.id!==ref.id||proof.source.profileId!==ref.profileId||
    proof.source.revision!==ref.revision||proof.source.policyVersion!==ref.policyVersion||
    proof.datasetHash!==row.value.payload.hash||proof.policyVersion!==row.value.metadata.policy.version){
    return false;
   }
   return effect.content===prepareDerivedAnalyticsCsv(proof);
  }
  if(!await eligibleSourcesCurrent(db,request.context,request.binding.sources))return false;
  const excerpts:string[]=[];
  for(const ref of request.binding.sources){
   if(ref.profileId!==request.context.profileId)return false;
   const row=await db.normalRecords.get([ref.profileId,ref.id]);
   if(!row||!normalRecord.safeParse(row.value).success||row.value.metadata.revision!==ref.revision||
    row.value.metadata.policy.version!==ref.policyVersion||!validateSourceLocator(row.value,ref))return false;
   const effective=await currentLineage(db,row.value.metadata);
   if(!effective||!permits(effective,false,effect.operation,scope))return false;
   const text=normalizedSourceText(row.value,ref);
   if(text===null)return false;
   excerpts.push(ref.offsets?text.slice(ref.offsets.start,ref.offsets.end):text);
  }
  return effect.content===excerpts.join('\n');
 }catch{return false;}
}
