import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {Capability} from '../contracts/capabilities';
import type {KnowledgeRepository} from './repository';
import type {NormalVectors} from './vector-store';
import type {EmbeddingRequest} from './embedding-codec';
import {embedLocal} from './embeddings';
import {reciprocalRankFusion} from './semantic';
import {searchExactCorpus} from './fallback-index';
import {searchIntent,matchesTyped} from './search-filters';

/** Optional local-only fusion. A failed embedding execution falls back to the exact lexical corpus. */
export async function semanticSearch(repo:KnowledgeRepository,vectors:NormalVectors,ctx:OperationContext,current:()=>OperationSnapshot,
 capability:Capability|undefined,input:unknown,assets:EmbeddingRequest['assets'],device:EmbeddingRequest['device']){
 const query=searchIntent.parse(input);
 if(query.cursor||!query.text)throw new Error('INVALID_INPUT');
 const snapshot=await repo.scanLocal(ctx);
 const eligible=snapshot.records.filter(record=>matchesTyped(record,query));
 const ids=new Set(eligible.map(record=>record.metadata.id));
 const lexical=searchExactCorpus(eligible,query.text).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
 let semantic:{id:string;score:number}[]=[];
 try{
  const result=await embedLocal(ctx,current,capability,{device,texts:[query.text],assets});
  if(result.ok&&result.value.vectors[0])semantic=await vectors.search(ctx,result.value.vectors[0],[...ids]);
 }catch{await repo.assertEpoch(ctx);}
 const fused=reciprocalRankFusion([lexical.map(row=>row.id),semantic.map(row=>row.id)],ids).slice(0,Math.min(8,query.limit));
 await repo.assertEpoch(ctx);
 return {results:fused,partial:snapshot.partial,engine:semantic.length?'local-hybrid':'lexical'};
}
