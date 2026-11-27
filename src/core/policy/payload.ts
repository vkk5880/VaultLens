import {z} from 'zod';
import {staticSetupDestination} from './static-setup';
import {boundedData} from '../contracts/worker-wire';

const text=z.string().max(32768);
const name=z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const data=z.unknown().refine(v=>boundedData(v,65536));
export const purposes=['inference','grounding','tool-followup','live','sync','remote-cleanup','sdk-setup',
 'token-refresh','config','asset-setup','model-setup','telemetry','user-transfer'] as const;
export type EgressPurpose=typeof purposes[number];

export function safeHttps(value:string):boolean {
 try{
  const url=new URL(value);
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.hash&&!url.search&&
   url.hostname.length>0&&url.href===value;
 }catch{return false;}
}
const url=z.string().max(2048).refine(safeHttps);
const media=z.object({filename:z.string().min(1).max(128),mime:z.enum(['image/jpeg','image/png','application/pdf','audio/wav','video/mp4']),
 base64:z.string().min(4).max(180000).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/),
 metadata:z.object({description:z.string().max(512)}).strict()}).strict();
const schema=z.object({
 purpose:z.enum(purposes),destination:z.string().max(2048),backend:name,project:name,model:name,
 system:text,query:text,history:z.array(z.object({role:z.enum(['user','assistant']),text}).strict()).max(32),
 snippets:z.array(text).max(20),attachments:z.array(media).max(8),
 tools:z.array(z.object({name,description:text,schema:data}).strict()).max(16),
 toolResults:z.array(z.object({name,arguments:data,result:data}).strict()).max(16),
 config:z.object({temperature:z.number().min(0).max(2),maxOutputTokens:z.number().int().min(1).max(8192),
 mode:z.enum(['ONLY_IN_CLOUD','PREFER_ON_DEVICE','PREFER_IN_CLOUD']),
 outputConstraint:z.enum(['plan','assessment','rewrite','enum']).optional(),
 grounding:z.enum(['none','search','url-context'])}).strict(),
 urls:z.array(url).max(8),headers:z.object({'content-type':z.literal('application/json').optional(),
  accept:z.literal('application/json').optional()}).strict(),
}).strict().superRefine((value,ctx)=>{
 if(!safeHttps(value.destination)){
  let allowed=false;
  try{const origin=new URL(value.destination).origin;allowed=value.purpose==='asset-setup'&&staticSetupDestination(value.destination,origin);}catch{/* invalid */}
  if(!allowed)ctx.addIssue({code:'custom',message:'Invalid destination'});
 }
 for(const item of value.attachments){
  if(!validMedia(item.mime,item.base64))ctx.addIssue({code:'custom',message:'Invalid attachment bytes'});
 }
 const names=value.tools.map(t=>t.name);
 if(new Set(names).size!==names.length||value.toolResults.some(t=>!names.includes(t.name)))
  ctx.addIssue({code:'custom',message:'Invalid tool scope'});
});
function validMedia(mime:string,base64:string):boolean{
 try{
  const decoded=atob(base64);
  if(btoa(decoded)!==base64)return false;
  if(mime==='image/jpeg')return decoded.length>=4&&decoded.startsWith('\xff\xd8\xff');
  if(mime==='image/png')return decoded.startsWith('\x89PNG\r\n\x1a\n');
  if(mime==='application/pdf')return decoded.startsWith('%PDF-');
  if(mime==='audio/wav')return decoded.startsWith('RIFF')&&decoded.slice(8,12)==='WAVE';
  return mime==='video/mp4'&&decoded.slice(4,8)==='ftyp';
 }catch{return false;}
}
export type Payload= z.infer<typeof schema>;
export type FrozenPayload=Readonly<{serialized:string;bytes:number}>;
const frozen=new WeakMap<FrozenPayload,number>();
const maxBytes=262144;

function sorted(value:unknown):unknown {
 if(Array.isArray(value))return value.map(sorted);
 if(value!==null&&typeof value==='object')return Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0).map(([k,v])=>[k,sorted(v)]));
 return value;
}

/** Canonical app fields, not a claim about SDK-internal encoding. */
export function freezePayload(input:unknown,adapterMaxBytes:number):FrozenPayload {
 if(!Number.isSafeInteger(adapterMaxBytes)||adapterMaxBytes<1||adapterMaxBytes>maxBytes||
  !boundedData(input,maxBytes))throw new Error('INVALID_INPUT');
 const result=schema.safeParse(input);
 if(!result.success)throw new Error('INVALID_INPUT');
 const serialized=JSON.stringify(sorted(result.data));
 const bytes=new TextEncoder().encode(serialized).length;
 if(bytes>adapterMaxBytes)throw new Error('QUOTA');
 const candidate=Object.freeze({serialized,bytes});frozen.set(candidate,adapterMaxBytes);return candidate;
}
export function payloadBudgetLimit(candidate:FrozenPayload):number{return frozen.get(candidate)??0;}
export function readPayload(candidate:FrozenPayload):Payload {
 if(!frozen.has(candidate))throw new Error('POLICY_DENIED');
 return schema.parse(JSON.parse(candidate.serialized));
}

/** Obvious credential/identifier markers are rejected in addition to independent human review.
 * This is not an anonymizer and cannot establish that a request is public.
 */
export function obviousSensitiveText(payload:Payload):boolean{
 const visible=JSON.stringify([payload.system,payload.query,payload.history,payload.snippets,payload.tools,
  payload.toolResults,payload.attachments.map(a=>[a.filename,a.metadata]),payload.urls]);
 return /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(visible)||
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\bBearer\s+[A-Za-z0-9._~+/-]{12,}|\b\d{3}-\d{2}-\d{4}\b/i.test(visible);
}
export function isControlPayload(payload:Payload):boolean{
 return ['sdk-setup','token-refresh','config','asset-setup','model-setup'].includes(payload.purpose)&&
  payload.system===''&&payload.query===''&&payload.history.length===0&&payload.snippets.length===0&&
  payload.attachments.length===0&&payload.tools.length===0&&payload.toolResults.length===0&&payload.urls.length===0&&
  payload.config.outputConstraint===undefined&&payload.config.grounding==='none'&&payload.config.mode==='ONLY_IN_CLOUD';
}
