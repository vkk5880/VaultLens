import type {KnowledgeDb} from '../storage/db';
import {currentLineage} from '../knowledge/lineage';
import {normalRecord} from '../storage/schema';
import type {EffectRequest,ScopedEffect} from '../policy/scoped-effect';
import type {AccountScope,AccountSelection} from './account-scope';
import {canonicalOperation,parseBrokerEnvelope} from './sync-envelope';
import {readQueued,reviewedWire} from './outbox';

/** Called inside Group 03's canonical read transaction; never decrypts or sends bytes. */
export async function verifyQueuedNormalSync(db:KnowledgeDb,accounts:AccountScope,selection:AccountSelection,
 request:EffectRequest,effect:ScopedEffect,destination:string,releaseVerified:()=>boolean):Promise<boolean>{
 try{
  if(effect.purpose!=='sync'||effect.destination!==destination||!releaseVerified()||!accounts.enabled(selection,'NORMAL')||
    request.context.profileId!==selection.profileId||request.context.policyEpoch!==selection.policyEpoch||
    request.binding.fence.accountGeneration!==selection.generation)return false;
  const op=parseBrokerEnvelope(effect.envelope);
  if(op.uid!==selection.uid||op.tier!=='NORMAL'||op.tombstone||op.policyEpoch!==selection.policyEpoch||
    op.namespace!==effect.namespace||op.localRevision!==effect.revision)return false;
  const queued=await readQueued(db,selection.profileId,op.operationId);
  if(!queued||queued.state!=='uncertain'||reviewedWire(queued,selection.policyEpoch)!==canonicalOperation(op))return false;
  const refs=request.binding.sources;
  if(refs.length!==1)return false;
  const ref=refs[0];
  if(!ref||ref.id!==op.recordId||ref.profileId!==selection.profileId||ref.revision!==op.localRevision||
    ref.offsets||ref.page!==undefined||ref.extractionVersion!==undefined||ref.chunkVersion!==undefined)return false;
  const row=await db.normalRecords.get([selection.profileId,op.recordId]);
  if(!row||!normalRecord.safeParse(row.value).success||
   await db.mutationJournal.where('[profileId+id]').equals([selection.profileId,op.recordId]).filter(j=>j.state!=='CLEANED').first())return false;
  const m=row.value.metadata,p=await currentLineage(db,m);
  if(m.state!=='active'||m.kind==='secret'||m.revision!==op.localRevision||m.policy.version!==ref.policyVersion||
    !p||p.storage!=='NORMAL'||p.egress==='NEVER'||p.sync!=='CIPHERTEXT_OPT_IN'||
    m.policy.egress==='NEVER'||m.policy.sync!=='CIPHERTEXT_OPT_IN')return false;
  return accounts.enabled(selection,'NORMAL')&&releaseVerified();
 }catch{return false;}
}

/** An unlocked host proves the encrypted canonical revision before the broker's read transaction.
 * Only opaque metadata and ciphertext are retained in the proof. Lock invalidates the closure. */
export interface VaultQueueProof {
 readonly wire:string;readonly profileId:string;readonly recordId:string;readonly revision:number;
 readonly policyVersion:number;readonly unlockGeneration:number;readonly policyEpoch:number;
 readonly ciphertext:Uint8Array;
 current():boolean;
}
export async function verifyQueuedVaultSync(db:KnowledgeDb,accounts:AccountScope,selection:AccountSelection,
 request:EffectRequest,effect:ScopedEffect,destination:string,releaseVerified:()=>boolean,proof:VaultQueueProof):Promise<boolean>{
 try{
  if(effect.purpose!=='sync'||effect.destination!==destination||!releaseVerified()||!accounts.enabled(selection,'VAULT')||
    !proof.current()||request.context.profileId!==selection.profileId||request.context.policyEpoch!==selection.policyEpoch||
    request.binding.fence.accountGeneration!==selection.generation||
    request.binding.fence.unlockGeneration!==proof.unlockGeneration)return false;
  const op=parseBrokerEnvelope(effect.envelope);
  if(op.uid!==selection.uid||op.tier!=='VAULT'||op.tombstone||op.policyEpoch!==selection.policyEpoch||
    op.namespace!==effect.namespace||op.localRevision!==effect.revision||proof.wire!==canonicalOperation(op)||
    proof.profileId!==selection.profileId||proof.recordId!==op.recordId||proof.revision!==op.localRevision||
    proof.policyEpoch!==selection.policyEpoch)return false;
  const queued=await readQueued(db,selection.profileId,op.operationId),refs=request.binding.sources,ref=refs[0];
  if(!queued||queued.state!=='uncertain'||reviewedWire(queued,selection.policyEpoch)!==proof.wire||refs.length!==1||!ref||
   ref.profileId!==proof.profileId||ref.id!==proof.recordId||ref.revision!==proof.revision||
   ref.policyVersion!==proof.policyVersion||ref.offsets||ref.page!==undefined||ref.contentHash!==undefined||
   ref.extractionVersion!==undefined||ref.chunkVersion!==undefined)return false;
  const row=await db.vaultEnvelopes.get([proof.profileId,proof.recordId]);
  if(!row||row.revision!==proof.revision||row.envelopeVersion!==1||row.ciphertext.length!==proof.ciphertext.length||
   row.ciphertext.some((b,i)=>b!==proof.ciphertext[i])||
   await db.mutationJournal.where('[profileId+id]').equals([proof.profileId,proof.recordId]).filter(j=>j.state!=='CLEANED').first())
   return false;
  return proof.current()&&accounts.enabled(selection,'VAULT')&&releaseVerified();
 }catch{return false;}
}
