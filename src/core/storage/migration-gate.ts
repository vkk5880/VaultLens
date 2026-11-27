import { v1Stores,v2Stores,v3Stores,KNOWLEDGE_SCHEMA_VERSION } from './migrations';
const versions:Readonly<Record<number,Readonly<Record<string,string>>>>={1:v1Stores,2:v2Stores,3:v3Stores};
export function schemaCompatible(version:number,range:Readonly<{min:number;max:number}>):boolean{
 return Number.isSafeInteger(version)&&Number.isSafeInteger(range.min)&&Number.isSafeInteger(range.max)&&
  range.min>0&&range.min<=version&&version<=range.max;
}
/** Only declared additive store changes may use the existing confirmation path.
 * A future destructive change needs an approved recovery/forward migration first.
 */
export function additiveUpgrade(from:number,to:number):boolean{
 if(!Number.isSafeInteger(from)||!Number.isSafeInteger(to)||from<1||to<from||to>KNOWLEDGE_SCHEMA_VERSION)return false;
 for(let n=from;n<to;n++){
  const prior=versions[n],next=versions[n+1];
  if(!prior||!next||Object.entries(prior).some(([key,value])=>next[key]!==value))return false;
 }
 return !!versions[to];
}
