import Dexie from 'dexie';
import {z} from 'zod';
import {identity} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import {DEVICE_ONLY} from '../storage/db';
import type {NormalRecord} from '../storage/schema';
import type {VaultRecord} from '../crypto/vault-repository';
import {exactPreparedSync} from './sync-crypto';
import type {PreparedSync} from './sync-crypto';
import {readEpoch} from '../storage/transactions';
import {parseOperation,canonicalOperation,MAX_SYNC_WIRE_BYTES} from './sync-envelope';

export const rowSchema=z.object({profileId:identity,id:identity,wire:z.string().max(MAX_SYNC_WIRE_BYTES),
 state:z.enum(['pending','uncertain','confirmed','quarantined','conflict','resolved']),attempts:z.number().int().min(0).max(5),reviewEpoch:z.number().int().nonnegative().safe().optional(),retryAt:z.number().int().nonnegative().safe().optional()}).strict();
export type OutboxRow=z.infer<typeof rowSchema>;
export const MAX_OUTBOX_OPERATIONS=1000;
export const MAX_OUTBOX_BYTES=32*1024*1024;
/** Only inside the canonical mutation's existing writer transaction; never a separate enqueue. */
export async function stageOutbox(db:KnowledgeDb,profileId:string,candidate:PreparedSync,value:NormalRecord|VaultRecord,policyEpoch:number,signal:AbortSignal):Promise<void>{
 identity.parse(profileId);
 const tx=Dexie.currentTransaction;
 if(!tx||tx.db!==db||!tx.storeNames.includes('outbox')||!tx.storeNames.includes('settings')||signal.aborted)
  throw new Error('POLICY_DENIED');
 const op=exactPreparedSync(candidate,profileId,value,policyEpoch),wire=candidate.wire;
 if(await readEpoch(db)!==op.policyEpoch||(await db.settings.get(DEVICE_ONLY))?.value!==false||signal.aborted)throw new Error('STALE_OPERATION');
 const prior=await db.outbox.get([profileId,op.operationId]);
 if(prior){
  if(rowSchema.parse(prior).wire!==wire)throw new Error('CONFLICT');
  return;
 }
 const rows=await db.outbox.where('profileId').equals(profileId).limit(MAX_OUTBOX_OPERATIONS+1).toArray();
 if(rows.length>=MAX_OUTBOX_OPERATIONS)throw new Error('QUOTA');
 const bytes=rows.reduce((sum,r)=>sum+new TextEncoder().encode(JSON.stringify(rowSchema.parse(r))).length,0);
 const row:OutboxRow={profileId,id:op.operationId,wire,state:'pending',attempts:0};
 if(bytes+new TextEncoder().encode(JSON.stringify(row)).length>MAX_OUTBOX_BYTES)throw new Error('QUOTA');
 if(signal.aborted)throw new Error('STALE_OPERATION');
 if(candidate.supersedes){
  const previous=await readQueued(db,profileId,candidate.supersedes);
  if(!previous||previous.state!=='conflict')throw new Error('CONFLICT');
  const old=parseOperation(previous.wire);
  if(old.uid!==op.uid||old.namespace!==op.namespace||old.tier!==op.tier||old.recordId!==op.recordId||
   old.deviceId!==op.deviceId||old.sealed.identity.keyId!==op.sealed.identity.keyId||old.generation>op.generation||
   old.localRevision>=op.localRevision||op.baseRevision===null||op.tombstone)
   throw new Error('CONFLICT');
  await db.outbox.put({...previous,state:'resolved'});
 }
 await db.outbox.add(row);
}
export async function readQueued(db:KnowledgeDb,profileId:string,id:string):Promise<OutboxRow|null>{
 const raw=await db.outbox.get([identity.parse(profileId),identity.parse(id)]);
 if(!raw)return null;
 const row=rowSchema.parse(raw);
 if(parseOperation(row.wire).operationId!==id)throw new Error('INVALID_INPUT');
 return row;
}
/** The original wire and creation epoch are immutable. This projection is only
 * for the newly approved broker request; remote ciphertext/digest are unchanged. */
export function reviewedWire(row:OutboxRow,epoch:number):string{
 const op=parseOperation(row.wire);
 if(row.reviewEpoch!==epoch||op.policyEpoch>epoch)throw new Error('STALE_OPERATION');
 return canonicalOperation({...op,policyEpoch:epoch});
}
export function nextAttempt(row:OutboxRow,explicitSession:boolean,now=Date.now()):OutboxRow{
 if(!explicitSession||row.state!=='pending'||row.attempts>=5||!Number.isSafeInteger(now)||now<(row.retryAt??0))throw new Error('POLICY_DENIED');
 // Persist uncertain before dispatch. An uncertain outcome requires a receipt check, not replay.
 return {...row,state:'uncertain',attempts:row.attempts+1};
}
export function retryDelay(attempt:number):number{
 if(!Number.isInteger(attempt)||attempt<1||attempt>5)throw new Error('INVALID_INPUT');
 return Math.min(60_000,1000*2**(attempt-1));
}

/** Only a proven non-send is eligible for an explicitly requested retry. */
export function retryNotBefore(attempt:number,now:number,random:number):number{
 if(!Number.isSafeInteger(now)||now<0||!Number.isFinite(random)||random<0||random>=1)throw new Error('INVALID_INPUT');
 const base=retryDelay(attempt);
 const at=now+Math.min(60_000,base+Math.floor(base*random));
 if(!Number.isSafeInteger(at))throw new Error('INVALID_INPUT');
 return at;
}
