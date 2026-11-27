import type {KnowledgeDb} from '../storage/db';
import {currentLineage} from '../knowledge/lineage';
import {normalRecord} from '../storage/schema';
import type {EffectRequest,ScopedEffect} from '../policy/scoped-effect';
import type {AccountScope,AccountSelection} from './account-scope';
import {canonicalOperation,parseBrokerEnvelope} from './sync-envelope';
import {readQueued} from './outbox';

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
  if(!queued||queued.state!=='uncertain'||queued.wire!==canonicalOperation(op))return false;
  const refs=request.binding.sources;
  if(refs.length!==1)return false;
  const ref=refs[0];
  if(!ref||ref.id!==op.recordId||ref.profileId!==selection.profileId||ref.revision!==op.localRevision||
    ref.offsets||ref.page!==undefined||ref.extractionVersion!==undefined||ref.chunkVersion!==undefined)return false;
  const row=await db.normalRecords.get([selection.profileId,op.recordId]);
  if(!row||!normalRecord.safeParse(row.value).success)return false;
  const m=row.value.metadata,p=await currentLineage(db,m);
  if(m.state!=='active'||m.kind==='secret'||m.revision!==op.localRevision||m.policy.version!==ref.policyVersion||
    !p||p.storage!=='NORMAL'||p.egress==='NEVER'||p.sync!=='CIPHERTEXT_OPT_IN'||
    m.policy.egress==='NEVER'||m.policy.sync!=='CIPHERTEXT_OPT_IN')return false;
  return accounts.enabled(selection,'NORMAL')&&releaseVerified();
 }catch{return false;}
}
