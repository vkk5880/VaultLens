import {readPayload} from './payload';
import type {Payload} from './payload';
import {matchesAdapter} from './egress';
import type {AdmissionCoordinator,AdmissionRequest,ConsentAudit,TransportAdapter} from './egress';
import {snapshotBinding} from './consent';
import type {ConsentStore} from './consent';
import type {Revocation,RequestTicket} from './revocation';
import {abortable,StreamBudget} from './stream';
import type {AuthorizedEvent,TransportEvent} from './stream';
import {ResultCommitGuard} from './result-commit';
import {readEffect,effectMatches,effectAcknowledgement} from './scoped-effect';
import type {EffectAdapter,EffectConsent,EffectRequest,ScopedEffect} from './scoped-effect';
import {LiveAdmission} from './live-admission';
import type {LiveRuntime} from './live-admission';
import type {LiveRequest} from './live-consent';

export type DispatchOutcome=Readonly<{status:'applied'|'denied'|'cancelled'|'failed';potentiallySent:boolean}>;
export type PersistResult=(data:unknown,guard:ResultCommitGuard)=>Promise<void>;
type Delivery=Readonly<{kind:'single';apply:(result:unknown)=>void;persist?:PersistResult}|{kind:'stream';apply:(event:AuthorizedEvent)=>void;persist?:PersistResult}>;
export type EffectRuntime=Readonly<{grants:EffectConsent;adapters:ReadonlyMap<string,EffectAdapter>;
 authorize(request:EffectRequest,effect:ScopedEffect):Promise<boolean>;current(request:EffectRequest):boolean}>;
type Handoff=Readonly<{ticket:RequestTicket;pending:Promise<unknown>|AsyncIterable<TransportEvent>}>;

/** Single admission broker. No automatic retry, replay or model-driven dispatch. */
export class EgressBroker {
 #pending=0;
 #active=new Map<string,Set<RequestTicket>>();
 #live:LiveAdmission|undefined;
 constructor(private readonly admission:AdmissionCoordinator,private readonly grants:ConsentStore,
  private readonly revocation:Revocation,private readonly audit:ConsentAudit,
  private readonly adapters:ReadonlyMap<string,TransportAdapter>,private readonly effects?:EffectRuntime,live?:LiveRuntime){
  if(live)this.#live=new LiveAdmission(admission,revocation,audit,live);
 }
 dispatch(request:AdmissionRequest,adapterId:string,apply:(result:unknown)=>void):Promise<DispatchOutcome>{
  return this.deliver(request,adapterId,{kind:'single',apply});
 }
 stream(request:AdmissionRequest,adapterId:string,apply:(event:AuthorizedEvent)=>void,persist?:PersistResult):Promise<DispatchOutcome>{
  return this.deliver(request,adapterId,{kind:'stream',apply,...(persist?{persist}:{})});
 }
 dispatchAndCommit(request:AdmissionRequest,adapterId:string,persist:PersistResult):Promise<DispatchOutcome>{
  return this.deliver(request,adapterId,{kind:'single',apply:()=>{},persist});
 }
 private async persist(request:AdmissionRequest,payload:Payload,ticket:RequestTicket,data:unknown,commit:PersistResult){
  // Writer obtains admission then profile lock; no recursive admission lock acquisition.
  const guard=new ResultCommitGuard(request,payload,ticket,this.revocation,this.admission);
  await commit(data,guard);
  if(!guard.committed)throw new Error('POLICY_DENIED');
 }
 private async apply(request:AdmissionRequest,payload:Payload,ticket:RequestTicket,sequence:number,effect:()=>void){
  await this.admission.run(ticket.signal,async()=>{
   if(!await this.admission.authorize(request,payload)||!this.admission.current(request)||
    !this.revocation.consume(ticket,request.binding.fence,sequence))throw new Error('CANCELLED');
   effect();
  });
 }
 private async consumeStream(request:AdmissionRequest,payload:Payload,handoff:Handoff,apply:(event:AuthorizedEvent)=>void,persist?:PersistResult){
  const iterator=(handoff.pending as AsyncIterable<TransportEvent>)[Symbol.asyncIterator]();
  const budget=new StreamBudget();
  try{
   for(;;){
    const step=await abortable(iterator.next(),handoff.ticket.signal);
    if(step.done)break;
    const event=budget.accept(step.value,handoff.ticket);
    await this.apply(request,payload,handoff.ticket,event.sequence,()=>{if(!budget.complete||!persist)apply(event);});
    if(budget.complete){
     if(persist)await this.persist(request,payload,handoff.ticket,event.data,persist);
     break;
    }
   }
   if(!budget.complete)throw new Error('INTERNAL');
  }finally{
   // A broken/hostile adapter must not hold the broker open during disposal.
   try{void Promise.resolve(iterator.return?.()).catch(()=>{});}catch{/* already closed */}
  }
 }
 private async deliver(request:AdmissionRequest,adapterId:string,delivery:Delivery):Promise<DispatchOutcome>{
  if(this.#pending>=16)return {status:'denied',potentiallySent:false};
  this.#pending++;
  let ticket:RequestTicket|undefined;
  let potentiallySent=false;
  let payload:Payload|undefined;
  try{
   request=Object.freeze({...request,binding:snapshotBinding(request.binding)});
   payload=readPayload(request.candidate);
   const reviewed=payload;
   const adapter=this.adapters.get(adapterId);
   if(!adapter||!matchesAdapter(adapter,reviewed,request.candidate.bytes)||
    (delivery.kind==='stream'&&!adapter.beginStream))return {status:'denied',potentiallySent};
   const handed=await this.admission.run(request.context.signal,async():Promise<Handoff>=>{
    if(!this.grants.valid(request.token,request.context,request.candidate,request.binding)||
     !await this.admission.authorize(request,reviewed))throw new Error('POLICY_DENIED');
    await this.audit.record(request.binding.fence,reviewed.purpose);
    if(!await this.admission.authorize(request,reviewed)||!this.admission.current(request)||
     !matchesAdapter(adapter,reviewed,request.candidate.bytes)||this.adapters.get(adapterId)!==adapter||
     !this.grants.valid(request.token,request.context,request.candidate,request.binding))throw new Error('POLICY_DENIED');
    const expires=this.grants.expiresAt(request.token,request.context,request.candidate,request.binding);
    if(expires===null)throw new Error('POLICY_DENIED');
    ticket=this.revocation.start(request.context,request.binding.fence,expires);
    if(ticket.signal.aborted)throw new Error('CANCELLED');
    const set=this.#active.get(request.token)??new Set<RequestTicket>();
    set.add(ticket);this.#active.set(request.token,set);
    const exact=readPayload(request.candidate);
    this.grants.reserve(request.token,request.context,request.candidate,request.binding);
    potentiallySent=true;
    const pending=delivery.kind==='stream'?adapter.beginStream!(exact,ticket.signal):Promise.resolve(adapter.begin(exact,ticket.signal));
    if(pending instanceof Promise)pending.catch(()=>{});
    return {pending,ticket};
   });
   if(delivery.kind==='stream')await this.consumeStream(request,reviewed,handed,delivery.apply,delivery.persist);
   else{
    const result=await abortable(handed.pending as Promise<unknown>,handed.ticket.signal);
    // Single responses receive the same bounded inert-data validation as stream frames.
    const event=new StreamBudget().accept({sequence:0,kind:'complete',data:result},handed.ticket);
    await this.apply(request,reviewed,handed.ticket,0,()=>{if(!delivery.persist)delivery.apply(event.data);});
    if(delivery.persist)await this.persist(request,reviewed,handed.ticket,event.data,delivery.persist);
   }
   return {status:'applied',potentiallySent};
  }catch(error){
   const cancelled=ticket?.signal.aborted||request.context.signal.aborted||
    (error instanceof Error&&error.message==='CANCELLED');
   const status=potentiallySent?(cancelled?'cancelled':'failed'):'denied';
   if(payload)try{await this.audit.outcome?.(request.binding.fence,payload.purpose,status);}catch{/* diagnostic only */}
   return {status,potentiallySent};
  }finally{
   this.#pending--;
   if(ticket){
    this.revocation.finish(ticket);
    const set=this.#active.get(request.token);set?.delete(ticket);
    if(!set?.size)this.#active.delete(request.token);
   }
  }
 }
 /** Non-inference effects share the same admission lock, request capacity, audit and cancellation. */
 async dispatchEffect(request:EffectRequest,adapterId:string,apply:(result:unknown)=>void):Promise<DispatchOutcome>{
  const runtime=this.effects;
  if(!runtime||this.#pending>=16)return {status:'denied',potentiallySent:false};
  this.#pending++;
  let ticket:RequestTicket|undefined,potentiallySent=false;
  try{
   request=Object.freeze({...request,binding:snapshotBinding(request.binding)});
   const effect=readEffect(request.candidate),adapter=runtime.adapters.get(adapterId);
   if(!adapter||!effectMatches(adapter,effect,request.candidate.bytes))return {status:'denied',potentiallySent};
   const handed=await this.admission.run(request.context.signal,async()=>{
    if(!runtime.grants.valid(request)||!await runtime.authorize(request,effect))throw new Error('POLICY_DENIED');
    await this.audit.record(request.binding.fence,effect.purpose==='backup-export'?'user-transfer':effect.purpose==='account-select'?'sdk-setup':(effect.purpose==='sync-control'||effect.purpose==='sync-read'||effect.purpose==='sync-inspect')?'sync':effect.purpose);
    if(!await runtime.authorize(request,effect)||!runtime.current(request)||!runtime.grants.valid(request)||
     runtime.adapters.get(adapterId)!==adapter||!effectMatches(adapter,effect,request.candidate.bytes))throw new Error('POLICY_DENIED');
    ticket=this.revocation.start(request.context,request.binding.fence);
    if(ticket.signal.aborted)throw new Error('CANCELLED');
    this.#active.set(request.token,new Set([ticket]));runtime.grants.reserve(request);
    potentiallySent=true;
    const pending=Promise.resolve(adapter.begin(readEffect(request.candidate),ticket.signal));pending.catch(()=>{});
    return {pending,ticket};
   });
   const response=await abortable(handed.pending,handed.ticket.signal);
   // Adapter acknowledges with a bounded content-free value, never raw protected bytes.
   const data=effectAcknowledgement(new StreamBudget(4096,1).accept({sequence:0,kind:'complete',data:response},handed.ticket).data);
   await this.admission.run(handed.ticket.signal,async()=>{
    if(!await runtime.authorize(request,effect)||!runtime.current(request)||
     !this.revocation.consume(handed.ticket,request.binding.fence,0))throw new Error('CANCELLED');
    apply(data);
   });
   return {status:'applied',potentiallySent};
  }catch(error){
   return {status:potentiallySent?(ticket?.signal.aborted||(error instanceof Error&&error.message==='CANCELLED')?'cancelled':'failed'):'denied',potentiallySent};
  }finally{
   this.#pending--;if(ticket){this.#active.delete(request.token);this.revocation.finish(ticket);}
  }
 }
 openLive(request:LiveRequest,adapterId:string):Promise<boolean>{return this.#live?.open(request,adapterId)??Promise.resolve(false);}
 liveMicrophone(request:LiveRequest,enabled:boolean,explicit:boolean):Promise<boolean>{return this.#live?.microphone(request,enabled,explicit)??Promise.resolve(false);}
 liveCapturing(request:LiveRequest):boolean{return this.#live?.isCapturing(request)??false;}
 sendLiveAudio(request:LiveRequest,sequence:number,frame:Uint8Array):Promise<boolean>{return this.#live?.send(request,sequence,frame)??Promise.resolve(false);}
 receiveLive(request:LiveRequest,event:TransportEvent,apply:(event:AuthorizedEvent)=>void):Promise<boolean>{return this.#live?.receive(request,event,apply)??Promise.resolve(false);}
 closeLive(token:string):void{this.#live?.close(token);}
 cancelGrant(token:string):void{
  this.grants.revoke(token);this.effects?.grants.revoke(token);this.#live?.close(token);
  for(const ticket of this.#active.get(token)??[])this.revocation.finish(ticket);
  this.#active.delete(token);
 }
 revoke():void{this.#live?.close();this.grants.revokeAll();this.effects?.grants.revokeAll();this.revocation.revokeAll();this.#active.clear();}
}
