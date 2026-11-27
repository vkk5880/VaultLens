import {dateOnly} from '../contracts/domain';

function calendarDate(epoch:number,zone:string):string{
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(epoch);
 const value=(key:string)=>parts.find(p=>p.type===key)?.value??'';
 return value('year')+'-'+value('month')+'-'+value('day');
}
/** First instant on a local calendar day; handles DST and rejects a skipped calendar date. */
export function calendarStart(date:string,zone:string){
 dateOnly.parse({date,zone});
 const nominal=Date.parse(date+'T00:00:00Z');
 let lo=nominal-48*3600000,hi=nominal+48*3600000;
 while(lo<hi){
  const mid=lo+Math.floor((hi-lo)/2);
  if(calendarDate(mid,zone)<date)lo=mid+1;else hi=mid;
 }
 if(calendarDate(lo,zone)!==date)throw new Error('INVALID_INPUT');
 return new Date(lo).toISOString();
}
export function calendarRange(from:string,before:string,zone:string){
 if(from>=before)throw new Error('INVALID_INPUT');
 return {from:calendarStart(from,zone),before:calendarStart(before,zone)};
}
