import { normalizeWithSpans } from './chunking';
export type TextMime='text/plain'|'text/markdown'|'application/json';
const MAX_BYTES=15*1024*1024, MAX_TEXT=131072;
const encoder=new TextEncoder();
function validateJson(text:string){
 let depth=0,quoted=false,escape=false;
 for(const ch of text){
  if(quoted){if(escape)escape=false;else if(ch==='\\')escape=true;else if(ch==='"')quoted=false;}
  else if(ch==='"')quoted=true;
  else if(ch==='{'||ch==='['){if(++depth>16)throw new Error('QUOTA');}
  else if(ch==='}'||ch===']')depth--;
 }
 let parsed:unknown;
 try{parsed=JSON.parse(text);}catch{throw new Error('INVALID_INPUT');}
 let nodes=0;
 const visit=(v:unknown)=>{
  if(++nodes>10000)throw new Error('QUOTA');
  if(v!==null&&typeof v==='object'){
   if(Array.isArray(v))v.forEach(visit);
   else for(const [k,val] of Object.entries(v)){
    if(['__proto__','prototype','constructor'].includes(k)||k.length>1024)throw new Error('INVALID_INPUT');
    visit(val);
   }
  }else if(typeof v==='number'&&!Number.isFinite(v))throw new Error('INVALID_INPUT');
 };
 visit(parsed);
}
/** Preview only. JSON is kept as inert source text, never merged into application state. */
export async function importText(bytes:Uint8Array,mime:TextMime){
 if(!['text/plain','text/markdown','application/json'].includes(mime))throw new Error('INVALID_INPUT');
 if(bytes.byteLength===0)throw new Error('INVALID_INPUT');
 if(bytes.byteLength>MAX_BYTES)throw new Error('QUOTA');
 const copy=new Uint8Array(bytes);
 let decoded:string;
 try{decoded=new TextDecoder('utf-8',{fatal:true}).decode(copy);}catch{throw new Error('INVALID_INPUT');}
 if(decoded.includes('\0'))throw new Error('INVALID_INPUT');
 if(decoded.length>MAX_TEXT||encoder.encode(decoded).byteLength>MAX_TEXT)throw new Error('QUOTA');
 if(mime==='application/json')validateJson(decoded);
 const text=normalizeWithSpans(decoded).text;
 if(text.length>MAX_TEXT||encoder.encode(text).byteLength>MAX_TEXT)throw new Error('QUOTA');
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',copy)),b=>b.toString(16).padStart(2,'0')).join('');
 return Object.freeze({mime,text,hash,parserVersion:1,encoding:'utf-8' as const});
}
