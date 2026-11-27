import {z} from 'zod';
import type {OperationContext} from '../contracts/runtime';
import {safeHttps} from './payload';
import {snapshotBinding,validLiveConsent} from './consent';
import type {GrantBinding,LiveConsent} from './consent';
import {activeOperation} from './epoch';

const name=z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const schema=z.object({destination:z.string().max(2048).refine(safeHttps),backend:name,project:name,model:name,
 durationMs:z.number().int().positive().max(300000),maxBytes:z.number().int().positive().max(16777216),
 maxFrames:z.number().int().positive().max(30000),tools:z.array(name).max(16),microphone:z.boolean(),
 camera:z.literal(false),automaticResume:z.literal(false)}).strict();
export type LiveSpec=Readonly<LiveConsent&{destination:string;backend:string;project:string;model:string}>;
export type LiveRequest=Readonly<{context:OperationContext;binding:GrantBinding;spec:LiveSpec;token:string}>;
export type LiveApproval=Readonly<{humanConfirmed:boolean;independentPublic:boolean;nonPersonal:boolean;
 nonConfidential:boolean;providerVerified:boolean;adapterVerified:boolean}>;
type Entry={request:LiveRequest;expires:number;opened:boolean;microphoneActive:boolean;bytes:number;frames:number};
export class LiveConsentStore {
 #entry:Entry|undefined;
 approve(context:OperationContext,binding:GrantBinding,input:unknown,approval:LiveApproval):LiveRequest{
  const scope=snapshotBinding(binding),value=schema.parse(input);
  if(this.#entry&&performance.now()>=this.#entry.expires)this.revokeAll();
  if(this.#entry||!activeOperation(context,scope.fence)||context.purpose!=='infer'||scope.sources.length||
   context.configVersion!==scope.configVersion||context.capabilityVersion!==scope.capabilityVersion||
   !validLiveConsent(value)||new Set(value.tools).size!==value.tools.length||
   approval.humanConfirmed!==true||approval.independentPublic!==true||approval.nonPersonal!==true||
   approval.nonConfidential!==true||approval.providerVerified!==true||approval.adapterVerified!==true)
   throw new Error('POLICY_DENIED');
  const spec=Object.freeze({...value,tools:Object.freeze([...value.tools])});
  const request=Object.freeze({context,binding:scope,spec,token:crypto.randomUUID()});
  this.#entry={request,expires:Math.min(context.deadline,performance.now()+spec.durationMs),
   opened:false,microphoneActive:false,bytes:0,frames:0};
  return request;
 }
 valid(request:LiveRequest):boolean{return this.expiresAt(request)!==null;}
 expiresAt(request:LiveRequest):number|null{
  const entry=this.#entry;
  return entry&&entry.request===request&&performance.now()<entry.expires&&
   activeOperation(request.context,request.binding.fence)?entry.expires:null;
 }
 reserveOpen(request:LiveRequest):void{
  if(!this.valid(request)||this.#entry!.opened)throw new Error('POLICY_DENIED');
  this.#entry!.opened=true;
 }
 setMicrophone(request:LiveRequest,enabled:boolean,explicit:boolean):boolean{
  if(!this.valid(request)||!this.#entry!.opened)return false;
  if(enabled&&(explicit!==true||request.spec.microphone!==true))return false;
  this.#entry!.microphoneActive=enabled;return true;
 }
 microphoneActive(request:LiveRequest):boolean{
  return this.valid(request)&&this.#entry!.opened&&this.#entry!.microphoneActive;
 }
 reserveFrame(request:LiveRequest,sequence:number,bytes:number):void{
  const entry=this.#entry;
  if(!entry||!this.microphoneActive(request)||sequence!==entry.frames||!Number.isSafeInteger(bytes)||
   bytes<1||bytes>65536||entry.frames>=request.spec.maxFrames||entry.bytes+bytes>request.spec.maxBytes)
   throw new Error('POLICY_DENIED');
  entry.frames++;entry.bytes+=bytes;
 }
 revoke(token:string):void{if(this.#entry?.request.token===token)this.#entry=undefined;}
 revokeAll():void{this.#entry=undefined;}
}
export interface LiveChannel {
 /** Adapter initiates each frame synchronously, with no hidden buffering or automatic retry. */
 sendAudio(bytes:Uint8Array,signal:AbortSignal):Promise<void>;
 close():void;
}
export interface LiveAdapter {
 readonly destination:string;readonly backend:string;readonly project:string;readonly model:string;
 readonly maxBytes:number;readonly maxFrames:number;readonly tools:readonly string[];
 open(spec:LiveSpec,signal:AbortSignal):Promise<LiveChannel>;
}
export function matchesLiveAdapter(adapter:LiveAdapter,spec:LiveSpec):boolean{
 return adapter.destination===spec.destination&&adapter.backend===spec.backend&&adapter.project===spec.project&&
  adapter.model===spec.model&&Number.isSafeInteger(adapter.maxBytes)&&adapter.maxBytes>=spec.maxBytes&&
  Number.isSafeInteger(adapter.maxFrames)&&adapter.maxFrames>=spec.maxFrames&&spec.tools.every(tool=>adapter.tools.includes(tool));
}
