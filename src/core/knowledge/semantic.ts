/** Optional P1 ranking math only; no model, network, or persisted vectors are enabled. */
export function cosine(a:readonly number[],b:readonly number[]):number {
 if(a.length===0||a.length!==b.length||a.length>4096)throw new Error('INVALID_INPUT');
 let dot=0, aa=0,bb=0;
 for(let i=0;i<a.length;i++){
   const x=a[i]!,y=b[i]!;
   if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>1||Math.abs(y)>1)throw new Error('INVALID_INPUT');
   dot+=x*y;aa+=x*x;bb+=y*y;
 }
 if(aa===0||bb===0)throw new Error('INVALID_INPUT');
 return Math.max(-1,Math.min(1,dot/Math.sqrt(aa*bb)));
}
export function reciprocalRankFusion(rankings:readonly (readonly string[])[],eligible:ReadonlySet<string>,k=60) {
 if(rankings.length>4||!Number.isSafeInteger(k)||k<1||k>1000)throw new Error('INVALID_INPUT');
 const scores=new Map<string,number>();
 for(const ranking of rankings){
   if(ranking.length>1000)throw new Error('INVALID_INPUT');
   const seen=new Set<string>();let position=0;
   for(const id of ranking){
     // Never accept a ranking that included unauthorized corpus members.
     if(!eligible.has(id))throw new Error('POLICY_DENIED');
     if(seen.has(id))continue;
     seen.add(id);position++;
     scores.set(id,(scores.get(id)??0)+1/(k+position));
   }
 }
 return [...scores].map(([id,score])=>({id,score})).sort((a,b)=>b.score-a.score||a.id.localeCompare(b.id));
}
