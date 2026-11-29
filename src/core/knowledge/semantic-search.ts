import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {Capability} from '../contracts/capabilities';
import type {NormalRecord} from '../storage/schema';
import type {KnowledgeRepository} from './repository';
import type {NormalVectors} from './vector-store';
import type {EmbeddingRequest} from './embedding-codec';
import {embedLocal} from './embeddings';
import {reciprocalRankFusion} from './semantic';
import {recordText,searchExactCorpus} from './fallback-index';
import {searchIntent,matchesTyped} from './search-filters';

const TRIGRAM_DIMS=64;
function trigramVector(value:string):Float32Array{
 const vec=new Float32Array(TRIGRAM_DIMS);
 const normalized=` ${value.normalize('NFC').toLocaleLowerCase('und').replace(/\s+/g,' ').trim().slice(0,4096)} `;
 if(normalized.length<3)return vec;
 for(let i=0;i<=normalized.length-3;i++){
  const c0=normalized.charCodeAt(i),c1=normalized.charCodeAt(i+1),c2=normalized.charCodeAt(i+2);
  const hash=((c0*31+c1)*31+c2)>>>0;
  vec[hash%TRIGRAM_DIMS]=(vec[hash%TRIGRAM_DIMS]??0)+1;
 }
 let norm=0;
 for(let i=0;i<TRIGRAM_DIMS;i++){const v=vec[i]!;norm+=v*v;}
 if(norm>0){const inv=1/Math.sqrt(norm);for(let i=0;i<TRIGRAM_DIMS;i++)vec[i]=vec[i]!*inv;}
 return vec;
}
function trigramDot(a:Float32Array,b:Float32Array):number{
 let dot=0;
 for(let i=0;i<TRIGRAM_DIMS;i++)dot+=a[i]!*b[i]!;
 return dot;
}
function rankTrigramCorpus(records:readonly NormalRecord[],query:string):{id:string;score:number}[]{
 const qVec=trigramVector(query);
 let qNorm=0;
 for(let i=0;i<TRIGRAM_DIMS;i++)qNorm+=qVec[i]!*qVec[i]!;
 if(qNorm===0)return [];
 const hits:{id:string;score:number}[]=[];
 for(const record of records){
  const text=`${record.payload.title} ${record.payload.tags.join(' ')} ${recordText(record)}`;
  const score=trigramDot(qVec,trigramVector(text));
  if(score>=0.18)hits.push({id:record.metadata.id,score});
 }
 return hits.sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
}

/** Optional local-only fusion. A failed embedding execution falls back to offline lexical + trigram ranking. */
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
 const rankings:string[][]=[lexical.map(row=>row.id)];
 if(semantic.length)rankings.push(semantic.map(row=>row.id));
 else rankings.push(rankTrigramCorpus(eligible,query.text).map(row=>row.id));
 const fused=reciprocalRankFusion(rankings,ids).slice(0,Math.min(8,query.limit));
 await repo.assertEpoch(ctx);
 return {results:fused,partial:snapshot.partial,engine:semantic.length?'local-hybrid':'lexical'};
}
