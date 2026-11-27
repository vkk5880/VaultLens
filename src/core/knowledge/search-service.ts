import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import type {PersistentIndex} from './persistent-index';
import {retrieveLocal} from './retrieval';
/** All ranking engines share canonical scope and freshness checks. No cloud fallback. */
export class SearchService{
 constructor(private readonly repo:KnowledgeRepository,private readonly persistent?:PersistentIndex){}
 search(ctx:OperationContext,input:unknown){
  const index=this.persistent;
  return retrieveLocal(this.repo,ctx,input,index?(context,records,text,limit)=>index.search(context,records,text,limit):undefined);
 }
 async rebuild(ctx:OperationContext){
  if(!this.persistent)return 'unavailable' as const;
  return this.persistent.rebuild(ctx);
 }
}
