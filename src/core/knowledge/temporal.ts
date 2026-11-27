import { instant } from '../contracts/domain';
export interface TemporalFact {id:string;subject:string;predicate:string;value:string;from:string;to?:string;recordedAt:string}
export function factsAsOf(facts:readonly TemporalFact[],at:string) {
 const time=Date.parse(instant.parse(at));
 if(facts.length>1000)throw new Error('INVALID_INPUT');
 const groups=new Map<string,TemporalFact[]>();
 for(const fact of facts){
  const from=Date.parse(instant.parse(fact.from));
  const to=fact.to===undefined?Infinity:Date.parse(instant.parse(fact.to));
  const recorded=Date.parse(instant.parse(fact.recordedAt));
  if(from>=to)throw new Error('INVALID_INPUT');
  if(from>time||time>=to||recorded>time)continue;
  const key=JSON.stringify([fact.subject,fact.predicate]);
  const group=groups.get(key)??[];group.push(fact);groups.set(key,group);
 }
 return [...groups.values()].map(values=>({facts:values,conflicting:new Set(values.map(f=>f.value)).size>1}));
}
