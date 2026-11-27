import type { Turn } from './chats';
import type { Source } from '../contracts/domain';
export interface ContextEvidence {source:Source;text:string;essential:boolean}
export interface ContextBudget {inputLimit:number;outputReserve:number;fixedOverhead:number;measure:(text:string)=>number}
export function assembleLocalContext(turns:readonly Turn[],evidence:readonly ContextEvidence[],budget:ContextBudget) {
 const available=budget.inputLimit-budget.outputReserve-budget.fixedOverhead;
 if(!Number.isSafeInteger(available)||available<=0||budget.outputReserve<0||budget.fixedOverhead<0) throw new Error('INVALID_INPUT');
 const cost=(text:string)=>{const n=budget.measure(text);if(!Number.isSafeInteger(n)||n<0) throw new Error('INVALID_INPUT');return n;};
 const selectedEvidence:ContextEvidence[]=[], selectedTurns:Turn[]=[];
 let remaining=available;
 for(const item of [...evidence].sort((a,b)=>Number(b.essential)-Number(a.essential))) {
   const n=cost(item.text);
   if(n>remaining){if(item.essential)throw new Error('CONTEXT_INSUFFICIENT');continue;}
   selectedEvidence.push(item);remaining-=n;
 }
 for(let i=turns.length-1;i>=0;i--){
   const turn=turns[i]!;
   if(turn.status!=='complete')continue;
   const n=cost(turn.role+': '+turn.text);
   if(n>remaining)break;
   selectedTurns.unshift(turn);remaining-=n;
 }
 return {turns:selectedTurns,evidence:selectedEvidence,olderContextUnavailable:selectedTurns.length<turns.length,remaining};
}
