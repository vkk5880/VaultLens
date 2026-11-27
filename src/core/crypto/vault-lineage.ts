import type {KnowledgeDb} from '../storage/db';
import type {RecordMetadata} from '../contracts/domain';
import {normalRecord} from '../storage/schema';
import {resolveLineage} from '../contracts/lineage';
import {validateSourceLocator} from '../knowledge/provenance';
import {openPackage} from './vault-repository';
import type {VaultRecord} from './vault-repository';
import type {VaultAccess} from './vault-session';

/** Plaintext dependency metadata exists only in this unlocked call. */
export async function vaultLineage(db:KnowledgeDb,access:VaultAccess,root:VaultRecord):Promise<RecordMetadata[]>{
 if(root.metadata.kind==='secret'){if(root.metadata.lineage.length)throw new Error('POLICY_DENIED');return [];}
 const found=new Map<string,VaultRecord>(),pending=[...root.metadata.lineage];let edges=0;
 while(pending.length){
  const ref=pending.pop()!;
  if(access.signal.aborted||++edges>1024||ref.profileId!==access.profileId||ref.id===root.metadata.id)throw new Error('POLICY_DENIED');
  let source=found.get(ref.id);
  if(!source){
   if(found.size>=127)throw new Error('QUOTA');
   const row=await db.vaultEnvelopes.get([access.profileId,ref.id]);
   if(!row||row.revision!==ref.revision||row.envelopeVersion!==1)throw new Error('STALE_OPERATION');
   source=(await openPackage(access,ref.id,ref.revision,row.ciphertext)).value;
   found.set(ref.id,source);pending.push(...source.metadata.lineage);
  }
  const m=source.metadata;
  if(m.kind==='secret'||m.revision!==ref.revision||m.policy.version!==ref.policyVersion||m.state!=='active')throw new Error('STALE_OPERATION');
  const normalized=normalRecord.parse({...source,metadata:{...m,policy:{...m.policy,storage:'NORMAL',egress:'NEVER',sync:'NEVER'}}});
  if(!validateSourceLocator(normalized,ref))throw new Error('STALE_OPERATION');
 }
 const ancestors=[...found.values()].map(r=>r.metadata),effective=resolveLineage(root.metadata,ancestors);
 if(!effective||effective.storage!=='VAULT'||effective.egress!==root.metadata.policy.egress||effective.sync!==root.metadata.policy.sync)
  throw new Error('POLICY_DENIED');
 return ancestors;
}
/** No plaintext reverse index for Vault. Refuse an individual mutation that would strand a protected dependency. */
export async function assertNoVaultDependents(db:KnowledgeDb,access:VaultAccess,id:string){
 const rows=await db.vaultEnvelopes.where('profileId').equals(access.profileId).limit(1001).toArray();
 if(rows.length>1000)throw new Error('QUOTA');
 let bytes=0;
 for(const row of rows){
  if(row.id===id)continue;
  bytes+=row.ciphertext.length;
  if(bytes>16*1024*1024||row.envelopeVersion!==1||access.signal.aborted)throw new Error('QUOTA');
  const {value}=await openPackage(access,row.id,row.revision,row.ciphertext);
  if(value.metadata.lineage.some(ref=>ref.id===id))throw new Error('CLEANUP_PENDING');
 }
}
