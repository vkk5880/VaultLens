import { z } from 'zod';
import { kind,identity,instant } from '../contracts/domain';
import type { OperationContext } from '../contracts/runtime';
import type { KnowledgeRepository } from './repository';
import { searchExactCorpus,recordText } from './fallback-index';

export const searchIntent=z.object({
 text:z.string().max(512).default(''),kinds:z.array(kind.exclude(['secret'])).max(10).default([]),
 ids:z.array(identity).max(20).default([]),tags:z.array(z.string().max(64)).max(32).default([]),
 updatedFrom:instant.optional(),updatedBefore:instant.optional(),
 limit:z.number().int().min(1).max(20).default(8),
}).strict().refine(v=>!v.updatedFrom||!v.updatedBefore||Date.parse(v.updatedFrom)<Date.parse(v.updatedBefore));
export async function retrieveLocal(repo:KnowledgeRepository,ctx:OperationContext,input:unknown) {
 const query=searchIntent.parse(input);
 const snapshot=await repo.scanLocal(ctx);
 const eligible=snapshot.records.filter(r=>
  (!query.kinds.length||query.kinds.includes(r.metadata.kind as Exclude<typeof r.metadata.kind,'secret'>))&&
  (!query.ids.length||query.ids.includes(r.metadata.id))&&query.tags.every(tag=>r.payload.tags.includes(tag))&&
  (!query.updatedFrom||Date.parse(r.metadata.updatedAt)>=Date.parse(query.updatedFrom))&&
  (!query.updatedBefore||Date.parse(r.metadata.updatedAt)<Date.parse(query.updatedBefore)));
 const scores=new Map(searchExactCorpus(eligible,query.text).map(r=>[r.id,r.score]));
 const candidates=eligible.filter(r=>scores.has(r.metadata.id)).sort((a,b)=>
  scores.get(b.metadata.id)!-scores.get(a.metadata.id)!||
  b.metadata.updatedAt.localeCompare(a.metadata.updatedAt)||a.metadata.id.localeCompare(b.metadata.id));
 await repo.assertEpoch(ctx);
 return {status:snapshot.partial?'partial':candidates.length?'ready':'no-match',
  results:candidates.slice(0,Math.min(query.limit,8)).map(r=>({id:r.metadata.id,revision:r.metadata.revision,
   policyVersion:r.metadata.policy.version,title:r.payload.title,text:recordText(r).slice(0,8192),score:scores.get(r.metadata.id)!})),
  policyEpoch:ctx.policyEpoch,snippetsTruncated:candidates.slice(0,Math.min(query.limit,8)).some(r=>recordText(r).length>8192)};
}
