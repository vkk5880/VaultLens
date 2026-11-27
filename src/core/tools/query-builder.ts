import type {z} from 'zod';
import type {toolArguments} from '../ai/schemas';
import type {NormalRecord} from '../storage/schema';
type Query=z.infer<typeof toolArguments.query_records>;
type Field=Query['sort']['field'];
type FieldValue=string|number|readonly string[]|null;
export function fieldValue(record:NormalRecord,field:Field):FieldValue{
 const fields=record.payload.fields as Record<string,unknown>;
 switch(field){
  case 'title':return record.payload.title;
  case 'text':return typeof fields.text==='string'?fields.text.slice(0,2048):null;
  case 'kind':return record.metadata.kind;
  case 'tags':return record.payload.tags;
  case 'date':{const date=fields.date as {date?:unknown}|undefined;return typeof date?.date==='string'?date.date:null;}
  case 'amount':case 'currency':{
   const total=fields.total as {minor?:unknown;currency?:unknown}|undefined;
   return field==='amount'?(typeof total?.minor==='number'?total.minor:null):(typeof total?.currency==='string'?total.currency:null);
  }
  case 'status':return typeof fields.status==='string'?fields.status:null;
 }
}
function matches(record:NormalRecord,filter:Query['filters'][number]){
 const value=fieldValue(record,filter.field);
 if(filter.op==='eq')return Array.isArray(value)?typeof filter.value==='string'&&value.includes(filter.value):value===filter.value;
 if(typeof value==='number'&&typeof filter.value==='number'){
  return filter.op==='lt'?value<filter.value:filter.op==='lte'?value<=filter.value:filter.op==='gt'?value>filter.value:value>=filter.value;
 }
 if(typeof value==='string'&&typeof filter.value==='string'){
  return filter.op==='lt'?value<filter.value:filter.op==='lte'?value<=filter.value:filter.op==='gt'?value>filter.value:value>=filter.value;
 }
 return false;
}
export function queryRecords(records:readonly NormalRecord[],query:Query){
 if((query.sort.field==='amount'||query.filters.some(f=>f.field==='amount'))&&
  !query.filters.some(f=>f.field==='currency'&&f.op==='eq'&&typeof f.value==='string'&&/^[A-Z]{3}$/.test(f.value)))throw new Error('INVALID_INPUT');
 return records.filter(r=>r.metadata.kind===query.kind&&query.filters.every(f=>matches(r,f))).sort((a,b)=>{
  const x=fieldValue(a,query.sort.field),y=fieldValue(b,query.sort.field);
  const compare=typeof x==='number'&&typeof y==='number'?x-y:JSON.stringify(x).localeCompare(JSON.stringify(y));
  return compare*(query.sort.direction==='asc'?1:-1)||a.metadata.id.localeCompare(b.metadata.id);
 });
}
type Calculation=z.infer<typeof toolArguments.calculate>;
function fraction(n:number):[bigint,bigint]{
 if(!Number.isFinite(n)||Math.abs(n)>Number.MAX_SAFE_INTEGER)throw new Error('INVALID_INPUT');
 const [mantissa,exponent='0']=n.toString().split('e');
 const [whole,decimal='']=mantissa!.split('.');
 const digits=BigInt(whole+decimal),shift=Number(exponent)-decimal.length;
 if(Math.abs(shift)>24)throw new Error('INVALID_INPUT');
 return shift>=0?[digits*10n**BigInt(shift),1n]:[digits,10n**BigInt(-shift)];
}
/** Decimal representation; division rounded half away from zero at 12 decimal places. */
export function calculate(input:Calculation):{decimal:string;rounded:boolean}{
 const [a,b]=fraction(input.left),[c,d]=fraction(input.right);
 let numerator:bigint,denominator:bigint;
 switch(input.operator){
  case 'add':numerator=a*d+c*b;denominator=b*d;break;
  case 'subtract':numerator=a*d-c*b;denominator=b*d;break;
  case 'multiply':numerator=a*c;denominator=b*d;break;
  case 'divide':if(c===0n)throw new Error('INVALID_INPUT');numerator=a*d;denominator=b*c;break;
 }
 if(denominator<0n){numerator=-numerator;denominator=-denominator;}
 const negative=numerator<0n;const absolute=negative?-numerator:numerator;
 const scale=10n**12n;const scaled=absolute*scale;
 const remainder=scaled%denominator;
 const rounded=scaled/denominator+(remainder*2n>=denominator?1n:0n);
 const tail=(rounded%scale).toString().padStart(12,'0').replace(/0+$/,'');
 return {decimal:(negative&&rounded!==0n?'-':'')+(rounded/scale).toString()+(tail?'.'+tail:''),rounded:remainder!==0n};
}
