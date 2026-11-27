import MiniSearch from 'minisearch';
import type {OperationContext} from '../contracts/runtime';
import type {Source} from '../contracts/domain';
import type {KnowledgeRepository} from './repository';
import {tokenize} from './fallback-index';

/** Group 03 authorizes the exact independent public query and record/span scope. No provider dispatch. */
export async function retrieveApprovedPublic(repo:KnowledgeRepository,ctx:OperationContext,sources:readonly Source[],publicQuery:string){
 const eligible=await repo.readExactApproved(ctx,sources,publicQuery);
 const docs=eligible.map((row,id)=>({id,text:row.text}));
 const index=new MiniSearch<{id:number;text:string}>({fields:['text'],tokenize});
 try{
  index.addAll(docs);
  const tokens=tokenize(publicQuery);
  const matches=tokens.length?index.search(tokens.join(' '),{combineWith:'AND',prefix:false,fuzzy:false}):docs.map(row=>({id:row.id,score:0}));
  const selected=[...matches].sort((a,b)=>b.score-a.score||Number(a.id)-Number(b.id)).slice(0,8).map(row=>eligible[Number(row.id)]!);
  await repo.readExactApproved(ctx,sources,publicQuery);
  // Titles and neighboring text are not inferred from approved snippets.
  return selected;
 }finally{index.removeAll();}
}
