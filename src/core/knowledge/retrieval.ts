import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import type {NormalRecord} from '../storage/schema';
import {searchExactCorpus,recordText} from './fallback-index';
import {searchIntent,matchesTyped} from './search-filters';
import {digestBytes} from '../storage/transactions';
export {searchIntent} from './search-filters';

type ExactRanker=(ctx:OperationContext,eligible:readonly NormalRecord[],query:string,limit:number)=>Promise<{id:string;score:number}[]|null>;
/** Ranking never receives records excluded by the host or typed filters. */
export async function retrieveLocal(repo:KnowledgeRepository,ctx:OperationContext,input:unknown,rank?:ExactRanker){
 const query=searchIntent.parse(input);
 const snapshot=await repo.scanLocal(ctx);
 const eligible=snapshot.records.filter(r=>matchesTyped(r,query));
 const {cursor,...intent}=query;
 const scope=await digestBytes(new TextEncoder().encode(JSON.stringify([intent,eligible.map(r=>[r.metadata.id,r.metadata.revision]).sort()])));
 if(cursor&&(cursor.epoch!==ctx.policyEpoch||cursor.scope!==scope))throw new Error('STALE_OPERATION');
 // A bounded SQLite top-k cannot support pagination over a wider result set. Use exact fallback for that case.
 let ranked:{id:string;score:number}[]|null=null;
 if(rank&&query.text&&eligible.length<=20)try{ranked=await rank(ctx,eligible,query.text,20);}catch{await repo.assertEpoch(ctx);}
 const allowed=new Set(eligible.map(r=>r.metadata.id));
 if(ranked&&ranked.some(r=>!allowed.has(r.id)||!Number.isFinite(r.score)))throw new Error('INVALID_RESULT');
 const scores=new Map((ranked??searchExactCorpus(eligible,query.text)).map(r=>[r.id,r.score]));
 if(query.expandLinked&&query.text){
  const seed=eligible.filter(r=>scores.has(r.metadata.id)).sort((a,b)=>scores.get(b.metadata.id)!-scores.get(a.metadata.id)!).slice(0,20);
  const seedIds=new Set(seed.map(r=>r.metadata.id));
  const links=new Set(seed.flatMap(r=>r.metadata.lineage.map(ref=>ref.id)));
  for(const candidate of eligible){
   if(scores.has(candidate.metadata.id))continue;
   if(links.has(candidate.metadata.id)||candidate.metadata.lineage.some(ref=>seedIds.has(ref.id)))scores.set(candidate.metadata.id,0);
  }
 }
 const candidates=eligible.filter(r=>scores.has(r.metadata.id)).sort((a,b)=>
  (query.sort==='relevance'?scores.get(b.metadata.id)!-scores.get(a.metadata.id)!:0)||
  b.metadata.updatedAt.localeCompare(a.metadata.updatedAt)||a.metadata.id.localeCompare(b.metadata.id));
 let start=0;
 if(cursor){start=candidates.findIndex(r=>r.metadata.id===cursor.id)+1;if(!start)throw new Error('STALE_OPERATION');}
 const conflicts=new Map<string,Set<string>>();
 for(const candidate of candidates){
  if(candidate.metadata.kind!=='fact')continue;
  const fields=candidate.payload.fields as {subject:string;predicate:string;value:string};
  const key=JSON.stringify([fields.subject,fields.predicate]);
  const values=conflicts.get(key)??new Set<string>();values.add(fields.value);conflicts.set(key,values);
 }
 const page=candidates.slice(start,start+Math.min(query.limit,8));
 const last=page[page.length-1];
 await repo.assertEpoch(ctx);
 return {status:snapshot.partial?'partial':candidates.length?'ready':'no-match',
  results:page.map(r=>({id:r.metadata.id,kind:r.metadata.kind,revision:r.metadata.revision,policyVersion:r.metadata.policy.version,
   title:r.payload.title,text:recordText(r).slice(0,8192),score:scores.get(r.metadata.id)!})),
  policyEpoch:ctx.policyEpoch,snippetsTruncated:page.some(r=>recordText(r).length>8192),
  nextCursor:last&&start+page.length<candidates.length?{epoch:ctx.policyEpoch,scope,id:last.metadata.id}:null,
  conflictingFacts:[...conflicts].filter(([,values])=>values.size>1).map(([key])=>JSON.parse(key) as [string,string]).slice(0,20),
  engine:ranked?'sqlite-fts5':'minisearch'};
}
