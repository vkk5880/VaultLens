import { intersectPolicies } from '../contracts/lineage';
import type { Policy, Source } from '../contracts/domain';
export interface LocalSummary {text:string;sources:readonly Source[];policy:Policy;epoch:number;modelVersion:string}
export function createSummary(text:string,sources:readonly Source[],policies:readonly Policy[],epoch:number,modelVersion:string):LocalSummary {
 if(!text||text.length>8192||sources.length===0||sources.length!==policies.length||!Number.isSafeInteger(epoch)||epoch<0||!modelVersion)throw new Error('INVALID_INPUT');
 const policy=intersectPolicies(policies,1);
 if(!policy)throw new Error('POLICY_DENIED');
 return {text,sources:[...sources],policy,epoch,modelVersion};
}
export function summaryCurrent(summary:LocalSummary,epoch:number,modelVersion:string,sourceCurrent:(source:Source)=>boolean) {
 return summary.epoch===epoch&&summary.modelVersion===modelVersion&&summary.sources.every(sourceCurrent);
}
