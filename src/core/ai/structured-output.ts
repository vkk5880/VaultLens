import type {z} from 'zod';
const encoder=new TextEncoder();
const forbidden=new Set(['__proto__','prototype','constructor']);
/** JSON.parse alone silently accepts duplicate keys; inspect the original token stream first. */
export function parseBoundedJson(raw:string):unknown{
 if(typeof raw!=='string'||encoder.encode(raw).length>16384)throw new Error('INVALID_INPUT');
 let i=0;
 const ws=()=>{while(/[\t\n\r ]/.test(raw[i]??'!'))i++;};
 const fail=():never=>{throw new Error('INVALID_INPUT');};
 function string():string{
  ws();if(raw[i]!=='"')return fail();
  const start=i++;
  while(i<raw.length){
   const c=raw[i++];
   if(c==='\\'){i++;continue;}
   if(c==='"'){
    const value:unknown=JSON.parse(raw.slice(start,i));
    if(typeof value!=='string'||encoder.encode(value).length>4096)return fail();
    return value;
   }
  }
  return fail();
 }
 function value(depth:number):void{
  ws();if(depth>8)fail();
  const c=raw[i];
  if(c==='{'){
   i++;ws();const keys=new Set<string>();
   if(raw[i]==='}'){i++;return;}
   for(;;){
    const key=string();if(forbidden.has(key)||keys.has(key)||keys.size>=50)fail();keys.add(key);
    ws();if(raw[i++]!==':')fail();value(depth+1);ws();
    if(raw[i]==='}'){i++;return;}if(raw[i++]!==',')fail();
   }
  }
  if(c==='['){
   i++;ws();if(raw[i]===']'){i++;return;}
   for(let n=0;;n++){
    if(n>=50)fail();value(depth+1);ws();
    if(raw[i]===']'){i++;return;}if(raw[i++]!==',')fail();
   }
  }
  if(c==='"'){string();return;}
  const token=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(raw.slice(i))?.[0];
  if(!token)return fail();
  if(!['true','false','null'].includes(token)){
   const n=Number(token);
   if(!Number.isFinite(n)||(Number.isInteger(n)&&!Number.isSafeInteger(n))||
    (n===0&&/[1-9]/.test(token.split(/[eE]/)[0]!)))fail();
  }
  i+=token.length;
 }
 try{value(0);ws();if(i!==raw.length)fail();return JSON.parse(raw) as unknown;}catch{return fail();}
}
export type StructuredResult<T>={status:'valid';value:T}|{status:'invalid'|'refused'|'truncated'};
export function validateStructured<T>(response:{text:string;finish:string;blocked:boolean},schema:z.ZodType<T>,format:'json'|'enum'='json'):StructuredResult<T>{
 if(response.blocked)return {status:'refused'};
 if(response.finish==='MAX_TOKENS')return {status:'truncated'};
 if(response.finish!=='STOP')return {status:'invalid'};
 try{
  if(encoder.encode(response.text).length>16384)return {status:'invalid'};
  const parsed=schema.safeParse(format==='json'?parseBoundedJson(response.text):response.text.trim());
  return parsed.success?{status:'valid',value:parsed.data}:{status:'invalid'};
 }catch{return {status:'invalid'};}
}
