import {readPayload} from './payload';
import {matchesAdapter} from './egress';
import type {AdmissionCoordinator,AdmissionRequest,ConsentAudit,TransportAdapter} from './egress';
import type {ConsentStore} from './consent';
import type {Revocation,RequestTicket} from './revocation';

export type DispatchOutcome=Readonly<{status:'applied'|'denied'|'cancelled'|'failed';potentiallySent:boolean}>;
function abortable(promise:Promise<unknown>,signal:AbortSignal):Promise<unknown>{
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(new Error('CANCELLED'));
  signal.addEventListener('abort',abort,{once:true});
  promise.then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort)).catch(()=>{});
  if(signal.aborted)abort();
 });
}

/** Only trusted adapters registered by the host can be invoked. No replay or automatic retry. */
export class EgressBroker {
 constructor(private readonly admission:AdmissionCoordinator,private readonly grants:ConsentStore,
  private readonly revocation:Revocation,private readonly audit:ConsentAudit,
  private readonly adapters:ReadonlyMap<string,TransportAdapter>){}
 async dispatch(request:AdmissionRequest,adapterId:string,apply:(result:unknown)=>void):Promise<DispatchOutcome>{
  let ticket:RequestTicket|undefined;
  let potentiallySent=false;
  try{
   const payload=readPayload(request.candidate);
   const adapter=this.adapters.get(adapterId);
   if(!adapter||!matchesAdapter(adapter,payload,request.candidate.bytes))return {status:'denied',potentiallySent};
   const handed=await this.admission.run(request.context.signal,async()=>{
    if(!this.grants.valid(request.token,request.candidate,request.binding)||
     !await this.admission.authorize(request,payload))throw new Error('POLICY_DENIED');
    await this.audit.record(request.binding.fence,payload.purpose);
    if(!this.admission.current(request)||!this.grants.valid(request.token,request.candidate,request.binding))
     throw new Error('POLICY_DENIED');
    ticket=this.revocation.start(request.context,request.binding.fence);
    if(ticket.signal.aborted)throw new Error('CANCELLED');
    // Reconstruct the reviewed input rather than reuse mutable caller data.
    const exact=readPayload(request.candidate);
    this.grants.reserve(request.token,request.candidate,request.binding);
    potentiallySent=true;
    // Do not await transport completion under the origin admission lock.
    const pending=Promise.resolve(adapter.begin(exact,ticket.signal));
    pending.catch(()=>{});
    return {pending,ticket};
   });
   const result=await abortable(handed.pending,handed.ticket.signal);
   await this.admission.run(handed.ticket.signal,async()=>{
    if(!await this.admission.authorize(request,payload)||!this.admission.current(request)||
     !this.revocation.consume(handed.ticket,request.binding.fence,0))throw new Error('CANCELLED');
    // Apply is a synchronous host effect. Durable commits independently use canonical revision fencing.
    apply(result);
   });
   return {status:'applied',potentiallySent};
  }catch{
   return {status:potentiallySent?(ticket?.signal.aborted||request.context.signal.aborted?'cancelled':'failed'):'denied',potentiallySent};
  }finally{if(ticket)this.revocation.finish(ticket);}
 }
 /** Invoke after the durable fence is closed; already handed-off bytes cannot be recalled. */
 revoke():void{this.grants.revokeAll();this.revocation.revokeAll();}
}
