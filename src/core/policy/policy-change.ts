import {policy,record,revision} from '../contracts/domain';
import type {Policy,RecordMetadata} from '../contracts/domain';

export type PolicyChangeReview=Readonly<{confirmed:boolean;independentPublic:boolean;ciphertextOptIn:boolean}>;
export type NormalPermission=Pick<Policy,'egress'|'sync'>;
/** A policy change is explicit owner intent, not a cloud grant or sync activation. */
export function allowsNormalPolicyChange(before:RecordMetadata,after:RecordMetadata,review:PolicyChangeReview):boolean{
 try{
  if(review.confirmed!==true||!record.safeParse(before).success||!record.safeParse(after).success||
   before.id!==after.id||before.profileId!==after.profileId||before.kind!==after.kind||
   before.policy.storage!=='NORMAL'||after.policy.storage!=='NORMAL'||
   before.state!=='active'||after.state!=='active'||before.revision+1!==after.revision||
   before.policy.version+1!==after.policy.version||JSON.stringify(before.lineage)!==JSON.stringify(after.lineage)||
   !policy.safeParse(after.policy).success)return false;
  if(after.policy.egress==='APPROVED_CLOUD'&&before.policy.egress!=='APPROVED_CLOUD'&&review.independentPublic!==true)return false;
  if(after.policy.sync==='CIPHERTEXT_OPT_IN'&&before.policy.sync!=='CIPHERTEXT_OPT_IN'&&review.ciphertextOptIn!==true)return false;
  return before.policy.egress!==after.policy.egress||before.policy.sync!==after.policy.sync;
 }catch{return false;}
}

/** Newly added or edited content is private by default; eligibility must be reviewed again. */
export function privateOnContentChange(input:Policy):Policy{
 const value=policy.parse(input);
 if(value.storage!=='NORMAL')throw new Error('POLICY_DENIED');
 if(value.egress==='NEVER'&&value.sync==='NEVER')return value;
 return {storage:'NORMAL',egress:'NEVER',sync:'NEVER',version:revision.parse(value.version+1)};
}
