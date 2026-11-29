import type {Policy,Source} from '../contracts/domain';
import {resolveLineage} from '../contracts/lineage';
import {validateSourceLocator} from '../knowledge/provenance';
import {normalRecord,threadSchema} from './schema';
import type {NormalRecord} from './schema';
import type {VaultRecord} from '../crypto/vault-repository';

type ArchiveRecord=NormalRecord|VaultRecord;
export type ArchiveGroup=Readonly<{value:ArchiveRecord;history:readonly ArchiveRecord[]}>;
/** Selection is closed and exact; never silently include unreviewed ancestors. */
export function validateArchiveGraph(groups:readonly ArchiveGroup[],authorize?:(policy:Policy,secret:boolean)=>boolean){
 const records=new Map<string,ArchiveRecord>();
 for(const {value} of groups){
  if(records.has(value.metadata.id)||value.metadata.state!=='active')throw new Error('INVALID_INPUT');
  records.set(value.metadata.id,value);
 }
 for(const {value,history} of groups)for(const root of [value,...history]){
  const m=root.metadata,found=new Map<string,ArchiveRecord>(),pending=[...m.lineage];let edges=0;
  if(m.kind==='secret'&&pending.length)throw new Error('POLICY_DENIED');
  while(pending.length){
   const ref=pending.pop()!,ancestor=records.get(ref.id);
   if(++edges>1024||ref.id===m.id||!ancestor||ref.profileId!==m.profileId||
    ancestor.metadata.profileId!==m.profileId||ancestor.metadata.kind==='secret'||
    ancestor.metadata.policy.storage!==m.policy.storage||ancestor.metadata.revision!==ref.revision||
    ancestor.metadata.policy.version!==ref.policyVersion)throw new Error('POLICY_DENIED');
   const normalized=normalRecord.parse({...ancestor,metadata:{...ancestor.metadata,
    policy:{...ancestor.metadata.policy,storage:'NORMAL',egress:'NEVER',sync:'NEVER'}}});
   if(!validateSourceLocator(normalized,ref))throw new Error('POLICY_DENIED');
   if(!found.has(ref.id)){
    if(found.size>=127)throw new Error('QUOTA');
    found.set(ref.id,ancestor);pending.push(...ancestor.metadata.lineage);
   }
  }
  const effective=m.lineage.length?resolveLineage(m,[...found.values()].map(v=>v.metadata)):m.policy;
  if(!effective||effective.storage!==m.policy.storage||
   (authorize&&!authorize(effective,m.kind==='secret')))throw new Error('POLICY_DENIED');
 }
}
/** Rebind only canonical source handles (including chat evidence), never arbitrary payload strings. */
export function rebindArchiveRecord<T extends ArchiveRecord>(value:T,profileId:string):T{
 const ref=(s:Source)=>({...s,profileId});
 const rebindBlock=<B extends NonNullable<ReturnType<typeof threadSchema.parse>['turns'][number]['blocks']>[number]>(b:B):B=>({
  ...b,
  sources:b.sources.map(ref),
  ...(b.kind==='reference-preview'?{source:ref(b.source)}:{}),
 });
 const fields=value.metadata.kind==='chat'?(()=>{const thread=threadSchema.parse(value.payload.fields);
  return {...thread,turns:thread.turns.map(t=>({...t,evidence:t.evidence.map(ref),
   ...(t.blocks!==undefined?{blocks:t.blocks.map(rebindBlock)}:{})}))};})():value.payload.fields;
 return {...value,metadata:{...value.metadata,profileId,lineage:value.metadata.lineage.map(ref),
  policy:{...value.metadata.policy,egress:'NEVER',sync:'NEVER'}},payload:{...value.payload,fields}} as T;
}
