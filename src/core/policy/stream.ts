import {boundedData} from '../contracts/worker-wire';
import type {RequestTicket} from './revocation';

export type TransportEvent=Readonly<{sequence:number;kind:'chunk'|'tool'|'complete';data:unknown}>;
export type AuthorizedEvent=TransportEvent&Readonly<{requestId:string;operationId:string;profileId:string;
 policyEpoch:number;accountGeneration:number;unlockGeneration:number;runtimeGeneration:number}>;
export class StreamBudget {
 #bytes=0;
 #events=0;
 #complete=false;
 constructor(private readonly maxBytes=262144,private readonly maxEvents=1024){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>1048576||
   !Number.isSafeInteger(maxEvents)||maxEvents<1||maxEvents>1024)throw new Error('INVALID_INPUT');
 }
 accept(input:TransportEvent,ticket:RequestTicket):AuthorizedEvent {
  if(this.#complete||this.#events>=this.maxEvents||!boundedData(input,65536)||
   !input||Object.keys(input).sort().join(',')!=='data,kind,sequence'||
   !['chunk','tool','complete'].includes(input.kind)||input.sequence!==this.#events)
   throw new Error('INVALID_INPUT');
  const data=structuredClone(input.data);
  const bytes=new TextEncoder().encode(JSON.stringify(data)).length;
  if(this.#bytes+bytes>this.maxBytes)throw new Error('QUOTA');
  this.#bytes+=bytes;this.#events++;
  this.#complete=input.kind==='complete';
  return Object.freeze({kind:input.kind,sequence:input.sequence,data,requestId:ticket.id,
   operationId:ticket.context.operationId,profileId:ticket.fence.profileId,policyEpoch:ticket.fence.policyEpoch,
   accountGeneration:ticket.fence.accountGeneration,unlockGeneration:ticket.fence.unlockGeneration,
   runtimeGeneration:ticket.fence.runtimeGeneration});
 }
 get complete(){return this.#complete;}
}
export function abortable<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(new Error('CANCELLED'));
  signal.addEventListener('abort',abort,{once:true});
  promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort)).catch(()=>{});
  if(signal.aborted)abort();
 });
}
