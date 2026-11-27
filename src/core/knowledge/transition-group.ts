import {z} from 'zod';
import {identity,revision} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';

const entry=z.object({id:identity,operationId:identity,revision,policyVersion:revision}).strict();
export type TransitionEntry=z.infer<typeof entry>;
export const transitionGroup=z.object({root:identity,entries:z.array(entry).min(1).max(32)}).strict().refine(g=>
 g.entries[0]?.operationId===g.root&&new Set(g.entries.map(e=>e.id)).size===g.entries.length&&
 new Set(g.entries.map(e=>e.operationId)).size===g.entries.length);
export const groupKey=(profileId:string,root:string)=>'transition:group:'+identity.parse(profileId)+':'+identity.parse(root);
export const ownerKey=(profileId:string,op:string)=>'transition:owner:'+identity.parse(profileId)+':'+identity.parse(op);
/** Only opaque identities/revisions are durable; source metadata remains in canonical records or ciphertext. */
export async function readTransitionGroup(db:KnowledgeDb,profileId:string,operationId:string){
 const row=await db.settings.get(ownerKey(profileId,operationId));
 const root=row?identity.parse(row.value):identity.parse(operationId);
 const stored=await db.settings.get(groupKey(profileId,root));
 if(!stored){if(row)throw new Error('CLEANUP_PENDING');return null;}
 if(typeof stored.value!=='string')throw new Error('INVALID_INPUT');
 const group=transitionGroup.parse(JSON.parse(stored.value));
 if(group.root!==root||!group.entries.some(e=>e.operationId===operationId))throw new Error('CONFLICT');
 return group;
}
