import {z} from 'zod';
import {identity} from '../contracts/domain';
import {boundedData} from '../contracts/worker-wire';
import type {OperationContext} from '../contracts/runtime';
import {safeHttps} from './payload';
import {snapshotBinding,maxGrantMs} from './consent';
import type {GrantBinding} from './consent';
import {sameFence,activeOperation} from './epoch';

const destination=z.string().max(2048).refine(safeHttps);
const opaque=z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const ciphertext=z.string().min(4).max(180000).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/);
const schema=z.union([
 z.object({purpose:z.literal('sync-inspect'),destination,uid:opaque,tier:z.enum(['NORMAL','VAULT'])}).strict(),
 z.object({purpose:z.literal('sync-read'),destination,uid:opaque,namespace:identity,tier:z.enum(['NORMAL','VAULT']),
  keyId:identity,generation:z.number().int().positive().safe(),after:identity.nullable(),recordId:identity.nullable(),conflictId:identity.nullable()}).strict()
  .refine(v=>(v.conflictId===null||v.recordId!==null)&&(v.recordId===null||v.after===null)),
 z.object({purpose:z.literal('backup-export'),artifactId:identity,digest:z.string().regex(/^[a-f0-9]{64}$/),
  byteLength:z.number().int().min(1).max(100*1024*1024)}).strict(),
 z.object({purpose:z.literal('sync-control'),destination,action:z.enum(['initialize','provision','enroll','revoke']),
  uid:opaque,tier:z.enum(['NORMAL','VAULT']),namespace:identity,keyId:identity,deviceId:identity,
  generation:z.number().int().nonnegative().safe(),intentId:identity.optional()}).strict().refine(v=>v.action==='revoke'?!!v.intentId:v.intentId===undefined),
 z.object({purpose:z.literal('account-select'),destination,provider:z.literal('google.com')}).strict(),
 z.object({purpose:z.literal('sync'),destination,namespace:opaque,envelope:ciphertext,revision:z.number().int().positive().safe()}).strict(),
 z.object({purpose:z.literal('remote-cleanup'),destination,namespace:opaque,receipt:opaque}).strict(),
 z.object({purpose:z.literal('telemetry'),destination,metric:z.enum(['request-count','latency-bucket','failure-count']),
  bucket:z.enum(['one','short','medium','long','error'])}).strict(),
 z.object({purpose:z.literal('user-transfer'),operation:z.enum(['clipboard','share','file-export']),
  encoding:z.enum(['text','ciphertext']),content:z.string().min(1).max(180000)}).strict(),
 z.object({purpose:z.literal('user-transfer'),operation:z.literal('file-export'),
  encoding:z.literal('derived-analytics-csv'),receiptId:identity,resultDigest:z.string().regex(/^[a-f0-9]{64}$/),
  content:z.string().min(1).max(180000)}).strict(),
 z.object({purpose:z.literal('user-transfer'),operation:z.literal('external-navigation'),destination}).strict(),
]);
export type ScopedEffect=z.infer<typeof schema>;
export function canonicalEffect(input:unknown):string{return JSON.stringify(schema.parse(input));}
export type FrozenEffect=Readonly<{serialized:string;bytes:number}>;
const prepared=new WeakSet<FrozenEffect>();
export function freezeEffect(input:unknown,maxBytes:number):FrozenEffect {
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>262144||!boundedData(input,262144))throw new Error('INVALID_INPUT');
 const parsed=schema.safeParse(input);
 if(!parsed.success)throw new Error('INVALID_INPUT');
 const effect=parsed.data;
 if(effect.purpose==='user-transfer'&&'encoding' in effect&&effect.encoding==='ciphertext'&&!ciphertext.safeParse(effect.content).success)
  throw new Error('INVALID_INPUT');
 const serialized=JSON.stringify(effect),bytes=new TextEncoder().encode(serialized).length;
 if(bytes>maxBytes)throw new Error('QUOTA');
 const candidate=Object.freeze({serialized,bytes});prepared.add(candidate);return candidate;
}
export function readEffect(candidate:FrozenEffect):ScopedEffect{
 if(!prepared.has(candidate))throw new Error('POLICY_DENIED');
 return schema.parse(JSON.parse(candidate.serialized));
}
export type EffectRequest=Readonly<{context:OperationContext;binding:GrantBinding;candidate:FrozenEffect;token:string}>;
export type EffectApproval=Readonly<{humanConfirmed:boolean;purposeVerified:boolean;providerVerified:boolean;
 encryptionVerified:boolean;separateOptIn:boolean}>;
type Entry={candidate:FrozenEffect;binding:GrantBinding;operationId:string;expires:number};
export function sameEffectBinding(a:GrantBinding,b:GrantBinding):boolean{
 return sameFence(a.fence,b.fence)&&a.sessionId===b.sessionId&&a.chatId===b.chatId&&
  a.configVersion===b.configVersion&&a.capabilityVersion===b.capabilityVersion&&JSON.stringify(a.sources)===JSON.stringify(b.sources);
}
export function effectPurposeMatches(context:OperationContext,effect:ScopedEffect):boolean{
 if(effect.purpose==='sync-inspect'||effect.purpose==='sync-read'||effect.purpose==='sync'||effect.purpose==='remote-cleanup'||effect.purpose==='account-select'||effect.purpose==='sync-control')return context.purpose==='sync';
 if(effect.purpose==='telemetry')return context.purpose==='probe';
 return context.purpose==='export';
}
/** Exact, single-use non-inference consent; distinct purpose schemas prevent generic permits. */
export class EffectConsent {
 #entries=new Map<string,Entry>();
 approve(context:OperationContext,binding:GrantBinding,candidate:FrozenEffect,approval:EffectApproval):EffectRequest{
  const scope=snapshotBinding(binding),effect=readEffect(candidate);
  if(!activeOperation(context,scope.fence)||!effectPurposeMatches(context,effect)||
   !identity.safeParse(context.operationId).success||context.configVersion!==scope.configVersion||
   context.capabilityVersion!==scope.capabilityVersion||approval.humanConfirmed!==true||
   approval.purposeVerified!==true||approval.providerVerified!==true)throw new Error('POLICY_DENIED');
  if((effect.purpose==='sync-inspect'||effect.purpose==='sync-read'||effect.purpose==='sync'||effect.purpose==='remote-cleanup'||effect.purpose==='telemetry'||effect.purpose==='sync-control')&&approval.separateOptIn!==true)
   throw new Error('POLICY_DENIED');
  if((effect.purpose==='sync-read'||effect.purpose==='backup-export'||effect.purpose==='sync'||(effect.purpose==='user-transfer'&&'encoding' in effect&&effect.encoding==='ciphertext'))&&
   (approval.encryptionVerified!==true||approval.separateOptIn!==true))throw new Error('POLICY_DENIED');
  if((effect.purpose==='sync-inspect'||effect.purpose==='sync-read'||effect.purpose==='backup-export'||effect.purpose==='telemetry'||effect.purpose==='account-select'||effect.purpose==='sync-control')&&scope.sources.length)throw new Error('POLICY_DENIED');
  if(effect.purpose==='user-transfer'&&'content' in effect&&!scope.sources.length)throw new Error('POLICY_DENIED');
  if(effect.purpose==='user-transfer'&&'encoding' in effect&&effect.encoding==='derived-analytics-csv'&&scope.sources.length!==1)
   throw new Error('POLICY_DENIED');
  if(effect.purpose==='sync'&&!scope.sources.length)throw new Error('POLICY_DENIED');
  for(const [id,entry] of this.#entries)if(performance.now()>=entry.expires)this.#entries.delete(id);
  if(this.#entries.size>=64)throw new Error('POLICY_DENIED');
  const token=crypto.randomUUID();
  this.#entries.set(token,{candidate,binding:scope,operationId:context.operationId,
   expires:Math.min(context.deadline,performance.now()+maxGrantMs)});
  return Object.freeze({context,binding:scope,candidate,token});
 }
 valid(request:EffectRequest):boolean{
  try{
   const entry=this.#entries.get(request.token);
   return !!entry&&performance.now()<entry.expires&&entry.candidate===request.candidate&&
    entry.operationId===request.context.operationId&&activeOperation(request.context,request.binding.fence)&&
    sameEffectBinding(entry.binding,snapshotBinding(request.binding))&&effectPurposeMatches(request.context,readEffect(request.candidate));
  }catch{return false;}
 }
 reserve(request:EffectRequest):void{
  if(!this.valid(request))throw new Error('POLICY_DENIED');
  this.#entries.delete(request.token);
 }
 revoke(token:string):void{this.#entries.delete(token);}
 revokeAll():void{this.#entries.clear();}
}
export interface EffectAdapter {
 readonly purpose:ScopedEffect['purpose'];
 readonly operation?:'clipboard'|'share'|'file-export'|'external-navigation';
 readonly encoding?:'text'|'ciphertext'|'derived-analytics-csv';
 readonly destination?:string;
 readonly maxBytes:number;
 begin(effect:ScopedEffect,signal:AbortSignal):Promise<unknown>;
}
export function effectMatches(adapter:EffectAdapter,effect:ScopedEffect,bytes:number):boolean{
 return adapter.purpose===effect.purpose&&Number.isSafeInteger(adapter.maxBytes)&&adapter.maxBytes>=bytes&&
  ('destination' in effect?adapter.destination===effect.destination:adapter.destination===undefined)&&
  (effect.purpose==='user-transfer'?adapter.operation===effect.operation:adapter.operation===undefined)&&
  (adapter.encoding!==undefined?'encoding' in effect&&adapter.encoding===effect.encoding:true);
}

const acknowledgement=z.object({status:z.enum(['complete','pending','denied']),
 receipt:opaque.optional(),revision:z.number().int().positive().safe().optional()}).strict();
export function effectAcknowledgement(input:unknown){
 const parsed=acknowledgement.safeParse(input);
 if(!parsed.success)throw new Error('INVALID_INPUT');
 return parsed.data;
}
