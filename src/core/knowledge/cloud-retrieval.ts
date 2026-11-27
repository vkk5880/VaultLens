import type {OperationContext} from '../contracts/runtime';
import type {Source} from '../contracts/domain';
import type {KnowledgeRepository} from './repository';
import {searchExactCorpus,recordText} from './fallback-index';

/** Group 03 issues the exact public scope and independent public query. This never dispatches to a provider. */
export async function retrieveApprovedPublic(repo:KnowledgeRepository,ctx:OperationContext,sources:readonly Source[],publicQuery:string){
 const eligible=await repo.readExactApproved(ctx,sources,publicQuery);
 const scores=new Map(searchExactCorpus(eligible,publicQuery).map(r=>[r.id,r.score]));
 const matches=eligible.filter(r=>scores.has(r.metadata.id)).sort((a,b)=>scores.get(b.metadata.id)!-scores.get(a.metadata.id)!||a.metadata.id.localeCompare(b.metadata.id)).slice(0,8);
 // Re-read the exact scope and authorization, rather than relying on epoch alone.
 await repo.readExactApproved(ctx,sources,publicQuery);
 return matches.map(r=>({id:r.metadata.id,revision:r.metadata.revision,title:r.payload.title,text:recordText(r).slice(0,8192)}));
}
