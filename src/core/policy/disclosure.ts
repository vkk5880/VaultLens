import {source,matchesSource} from '../contracts/domain';
import type {Source} from '../contracts/domain';
import {boundedData} from '../contracts/worker-wire';
import {safeHttps} from './payload';
import {sameFence,validFence} from './epoch';
import type {RuntimeFence} from './epoch';

export const externalDenial=Object.freeze({status:'denied' as const});
/** Citation aliases are scoped to this operation; canonical identifiers never appear in external results. */
export class DisclosureMap {
 #sources=new Map<string,Source>();
 #fence:RuntimeFence;
 constructor(fence:RuntimeFence){
  if(!validFence(fence))throw new Error('POLICY_DENIED');
  this.#fence=Object.freeze({...fence});
 }
 add(ref:Source,eligible:readonly Source[]):string{
  const parsed=source.parse(ref);
  if(this.#sources.size>=32||parsed.profileId!==this.#fence.profileId||
   !eligible.some(s=>matchesSource(parsed,s)))throw new Error('POLICY_DENIED');
  const alias=crypto.randomUUID();
  this.#sources.set(alias,parsed);return alias;
 }
 resolve(alias:string,current:RuntimeFence,authorized:(ref:Source)=>boolean):Source|null{
  try{
   const ref=this.#sources.get(alias);
   if(!ref||!sameFence(this.#fence,current))return null;
   const copy=structuredClone(ref);
   return authorized(copy)===true?structuredClone(ref):null;
  }catch{return null;}
 }
 clear():void{this.#sources.clear();}
}
export function allowsExternalLink(value:unknown,explicit:boolean):boolean{
 return explicit===true&&typeof value==='string'&&safeHttps(value);
}
/** Tool proposals/results are inert data. Any actual follow-up requires a new exact grant. */
export function validatedToolResult(input:unknown,approvedSchema:(value:unknown)=>boolean):unknown|null{
 try{
  if(!boundedData(input,65536))return null;
  const copy=structuredClone(input);
  return approvedSchema(copy)===true&&boundedData(copy,65536)?copy:null;
 }catch{return null;}
}

/** Aggregate suppression is separate from model tool execution. The analytics owner supplies a
 * verified minimum cell size and proves the corpus is independently public and explicitly scoped.
 * Population counts are used only for suppression and never emitted as hidden metadata.
 */
export function discloseAggregate(input:unknown,minimumCellSize:number,eligiblePublic:boolean,reviewed:boolean):readonly {label:string;value:number}[]|null{
 if(eligiblePublic!==true||reviewed!==true||!Number.isSafeInteger(minimumCellSize)||minimumCellSize<2||
  !Array.isArray(input)||input.length<1||input.length>100||!boundedData(input,65536))return null;
 const result:{label:string;value:number}[]=[];
 for(const row of input){
  if(!row||typeof row!=='object'||Object.keys(row).sort().join(',')!=='label,population,value'||
   typeof row.label!=='string'||!row.label.trim()||row.label.length>128||typeof row.value!=='number'||
   !Number.isFinite(row.value)||!Number.isSafeInteger(row.population)||row.population<minimumCellSize)return null;
  result.push({label:row.label,value:row.value});
 }
 return result;
}
