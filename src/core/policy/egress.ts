import type {OperationContext} from '../contracts/runtime';
import type {GrantBinding} from './consent';
import type {EgressPurpose,FrozenPayload,Payload} from './payload';
import type {RuntimeFence} from './epoch';

export type AdmissionRequest=Readonly<{context:OperationContext;binding:GrantBinding;candidate:FrozenPayload;token:string}>;
export interface AdmissionCoordinator {
 run<T>(signal:AbortSignal,work:()=>Promise<T>):Promise<T>;
 /** Must read canonical state and all source revisions inside the admission lock. */
 authorize(request:AdmissionRequest,payload:Payload):Promise<boolean>;
 /** Synchronous final check of the trusted host generation and runtime gate. */
 current(request:AdmissionRequest):boolean;
}
export interface TransportAdapter {
 readonly destination:string; readonly backend:string; readonly project:string; readonly model:string;
 readonly purposes:readonly EgressPurpose[]; readonly maxBytes:number;
 readonly mode:Payload['config']['mode']; readonly grounding:Payload['config']['grounding'];
 readonly tools:readonly string[]; readonly media:boolean;
 /** Trusted Group 04/08 adapter: invocation is synchronous; async result is awaited outside lock. */
 begin(payload:Payload,signal:AbortSignal):Promise<unknown>;
}
export interface ConsentAudit {
 record(fence:RuntimeFence,purpose:EgressPurpose):Promise<void>;
}
export function matchesAdapter(adapter:TransportAdapter,payload:Payload,bytes:number):boolean{
 return adapter.destination===payload.destination&&adapter.backend===payload.backend&&adapter.project===payload.project&&
 adapter.model===payload.model&&adapter.purposes.includes(payload.purpose)&&adapter.mode===payload.config.mode&&
 adapter.grounding===payload.config.grounding&&payload.tools.every(tool=>adapter.tools.includes(tool.name))&&
 (payload.attachments.length===0||adapter.media===true)&&Number.isSafeInteger(adapter.maxBytes)&&bytes<=adapter.maxBytes;
}

/** No record or arbitrary payload may use a setup permit. A trusted caller registers exact control requests. */
export type SetupPurpose='sdk-setup'|'token-refresh'|'config'|'asset-setup'|'model-setup';
export type SetupPermit=Readonly<{purpose:SetupPurpose;destination:string;sessionId:string;fence:RuntimeFence;expires:number}>;
export function guardedFetch(url:string,init:RequestInit,signal:AbortSignal):Promise<Response>{
 return fetch(url,{...init,signal,redirect:'error',credentials:'omit',referrerPolicy:'no-referrer',cache:'no-store'});
}
