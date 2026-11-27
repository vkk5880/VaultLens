import { z } from 'zod';
import { kind, identity, source, revision, instant } from '../contracts/domain';
const label=z.string().min(1).max(256);
export const extractionSchema=z.object({
 title:label,summary:z.string().max(8192),kind:kind.exclude(['secret']),category:z.enum(['personal','work','finance','reference','other']),
 tags:z.array(label.max(64)).max(32),entities:z.array(label).max(64),dates:z.array(label).max(32),
 links:z.array(label).max(32),actions:z.array(label).max(32),sensitivity:z.enum(['unknown','private','public']),
 facts:z.array(z.object({subject:label,predicate:label,value:label,origin:z.enum(['literal','inferred']),confidence:z.number().min(0).max(1)}).strict()).max(32),
}).strict();
export const proposalSchema=z.object({id:identity,operationId:identity,source:source,expectedRevision:revision,
 proposed:extractionSchema,expiresAt:instant,status:z.enum(['pending','accepted','rejected'])}).strict();
export function reviewProposal(input:unknown,currentRevision:number,now:number,decision:'accepted'|'rejected') {
 const proposal=proposalSchema.parse(input);
 if(proposal.status!=='pending'||proposal.expectedRevision!==currentRevision||Date.parse(proposal.expiresAt)<=now) throw new Error('STALE_OPERATION');
 // Acceptance is a review outcome only; a canonical mutation requires separate repository authorization.
 return proposalSchema.parse({...proposal,status:decision});
}
