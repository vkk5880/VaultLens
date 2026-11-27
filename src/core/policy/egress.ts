import type {OperationContext} from '../contracts/runtime';
import type {GrantBinding} from './consent';
import type {EgressPurpose,FrozenPayload,Payload} from './payload';
import type {RuntimeFence} from './epoch';
import type {TransportEvent} from './stream';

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
 /** Must initiate transport at invocation; never defer a send until iterator.next(). */
 beginStream?(payload:Payload,signal:AbortSignal):AsyncIterable<TransportEvent>;
}
export interface ConsentAudit {
 record(fence:RuntimeFence,purpose:EgressPurpose):Promise<void>;
 outcome?(fence:RuntimeFence,purpose:EgressPurpose,outcome:'denied'|'cancelled'|'failed'):Promise<void>;
}
export function matchesAdapter(adapter:TransportAdapter,payload:Payload,bytes:number):boolean{
 return adapter.destination===payload.destination&&adapter.backend===payload.backend&&adapter.project===payload.project&&
 adapter.model===payload.model&&adapter.purposes.includes(payload.purpose)&&adapter.mode===payload.config.mode&&
 adapter.grounding===payload.config.grounding&&payload.tools.every(tool=>adapter.tools.includes(tool.name))&&
 (payload.attachments.length===0||adapter.media===true)&&Number.isSafeInteger(adapter.maxBytes)&&adapter.maxBytes>0&&bytes>0&&bytes<=adapter.maxBytes;
}

