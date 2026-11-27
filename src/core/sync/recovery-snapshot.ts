import {canonicalOperation} from './sync-envelope';
import type {SyncOperation} from './sync-envelope';
import type {RemotePage} from './read-adapter';

export const MAX_RECOVERY_RECORDS=1000;
export const MAX_RECOVERY_BYTES=32*1024*1024;
type ReadPage=(after:string|null)=>Promise<RemotePage>;

/** A bounded server-confirmed scan. Reject repeated IDs, broken cursors and partial snapshots. */
export async function collectRecoverySnapshot(read:ReadPage,current:()=>boolean):Promise<RemotePage>{
 const operations:SyncOperation[]=[],seen=new Set<string>();let after:string|null=null,bytes=0;
 for(let n=0;n<=MAX_RECOVERY_RECORDS/20;n++){
  if(!current())throw new Error('STALE_OPERATION');
  const page=await read(after);
  if(!current())throw new Error('STALE_OPERATION');
  if(page.operations.length>20||page.complete!== (page.next===null))throw new Error('INVALID_INPUT');
  for(const op of page.operations){
   if(seen.has(op.recordId))throw new Error('CONFLICT');
   seen.add(op.recordId);bytes+=new TextEncoder().encode(canonicalOperation(op)).length;
   if(seen.size>MAX_RECOVERY_RECORDS||bytes>MAX_RECOVERY_BYTES)throw new Error('QUOTA');
   operations.push(op);
  }
  if(page.complete)return Object.freeze({operations:Object.freeze(operations),next:null,complete:true});
  if(!page.next||page.next===after||page.operations.at(-1)?.recordId!==page.next)throw new Error('INVALID_INPUT');
  after=page.next;
 }
 throw new Error('QUOTA');
}
/** Two matching bounded scans detect observable concurrent edits; not a server snapshot lock. */
export async function confirmRecoverySnapshot(read:ReadPage,current:()=>boolean):Promise<RemotePage>{
 const first=await collectRecoverySnapshot(read,current),second=await collectRecoverySnapshot(read,current);
 if(!current()||first.operations.length!==second.operations.length||
  first.operations.some((op,i)=>canonicalOperation(op)!==canonicalOperation(second.operations[i])))
  throw new Error('CONFLICT');
 return second;
}
