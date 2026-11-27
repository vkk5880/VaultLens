import type {AdmissionCoordinator,ConsentAudit} from './egress';
import type {Revocation,RequestTicket} from './revocation';
import {abortable,StreamBudget} from './stream';
import type {AuthorizedEvent,TransportEvent} from './stream';
import {matchesLiveAdapter} from './live-consent';
import type {LiveAdapter,LiveChannel,LiveConsentStore,LiveRequest} from './live-consent';

export type LiveRuntime=Readonly<{grants:LiveConsentStore;adapters:ReadonlyMap<string,LiveAdapter>;
 authorize(request:LiveRequest):Promise<boolean>;current(request:LiveRequest):boolean}>;
type Active={request:LiveRequest;ticket:RequestTicket;channel:LiveChannel;budget:StreamBudget;adapter:LiveAdapter;adapterId:string};
/** Internal Live extension of EgressBroker; shares its origin admission coordinator and revocation. */
export class LiveAdmission {
 #active:Active|undefined;
 #opening:RequestTicket|undefined;
 #openingToken:string|undefined;
 #inFlight=false;
 constructor(private readonly admission:AdmissionCoordinator,private readonly revocation:Revocation,
  private readonly audit:ConsentAudit,private readonly runtime:LiveRuntime){}
 async open(request:LiveRequest,adapterId:string):Promise<boolean>{
  if(this.#active||this.#opening||this.#inFlight)return false;
  this.#inFlight=true;
  let ticket:RequestTicket|undefined,channel:LiveChannel|undefined;
  try{
   const adapter=this.runtime.adapters.get(adapterId);
   if(!adapter||!matchesLiveAdapter(adapter,request.spec))return false;
   const handed=await this.admission.run(request.context.signal,async()=>{
    if(!this.runtime.grants.valid(request)||!await this.runtime.authorize(request))throw new Error('POLICY_DENIED');
    await this.audit.record(request.binding.fence,'live');
    if(!await this.runtime.authorize(request)||!this.runtime.current(request)||
     this.runtime.adapters.get(adapterId)!==adapter||!matchesLiveAdapter(adapter,request.spec))throw new Error('POLICY_DENIED');
    const expires=this.runtime.grants.expiresAt(request);
    if(expires===null)throw new Error('POLICY_DENIED');
    ticket=this.revocation.start(request.context,request.binding.fence,expires);this.#opening=ticket;this.#openingToken=request.token;
    this.runtime.grants.reserveOpen(request);
    const pending=Promise.resolve(adapter.open(request.spec,ticket.signal));
    // A channel arriving after cancellation is disposed, not installed.
    pending.then(value=>{if(ticket?.signal.aborted)value.close();},()=>{}).catch(()=>{});
    return {pending,ticket};
   });
   channel=await abortable(handed.pending,handed.ticket.signal);
   const accepted=await this.admission.run(handed.ticket.signal,async()=>{
    if(!this.runtime.grants.valid(request)||!await this.runtime.authorize(request)||!this.runtime.current(request)||
     !this.revocation.current(handed.ticket,request.binding.fence)||this.runtime.adapters.get(adapterId)!==adapter)return false;
    this.#active={request,ticket:handed.ticket,channel:channel!,budget:new StreamBudget(),adapter,adapterId};
    handed.ticket.signal.addEventListener('abort',()=>this.close(request.token),{once:true});return true;
   });
   return accepted;
  }catch{return false;}
  finally{
   this.#inFlight=false;this.#opening=undefined;this.#openingToken=undefined;
   if(!this.#active){if(ticket)this.revocation.finish(ticket);try{channel?.close();}catch{/* best effort */}this.runtime.grants.revoke(request.token);}
  }
 }
 private current(request:LiveRequest,active:Active):boolean{
  return this.#active===active&&active.request===request&&this.runtime.grants.valid(request)&&this.runtime.current(request)&&
   this.revocation.current(active.ticket,request.binding.fence)&&this.runtime.adapters.get(active.adapterId)===active.adapter&&
   matchesLiveAdapter(active.adapter,request.spec);
 }
 async microphone(request:LiveRequest,enabled:boolean,explicit:boolean):Promise<boolean>{
  const active=this.#active;
  if(!active||active.request!==request)return false;
  // Disabling closes capture immediately, even if storage is unavailable.
  if(!enabled)return this.runtime.grants.setMicrophone(request,false,true);
  try{return await this.admission.run(active.ticket.signal,async()=>
   await this.runtime.authorize(request)&&this.current(request,active)&&this.runtime.grants.setMicrophone(request,true,explicit));}
  catch{return false;}
 }
 isCapturing(request:LiveRequest):boolean{
  const active=this.#active;
  return !!active&&this.current(request,active)&&this.runtime.grants.microphoneActive(request);
 }
 async send(request:LiveRequest,sequence:number,frame:Uint8Array):Promise<boolean>{
  const active=this.#active;
  if(!active||active.request!==request||this.#inFlight||!(frame instanceof Uint8Array)||frame.byteLength<1||frame.byteLength>65536)return false;
  this.#inFlight=true;const bytes=new Uint8Array(frame);
  try{
   const handoff=await this.admission.run(active.ticket.signal,async()=>{
    if(!await this.runtime.authorize(request)||!this.current(request,active))throw new Error('POLICY_DENIED');
    this.runtime.grants.reserveFrame(request,sequence,bytes.byteLength);
    const pending=Promise.resolve(active.channel.sendAudio(bytes,active.ticket.signal));pending.catch(()=>{});
    return {pending};
   });
   await abortable(handoff.pending,active.ticket.signal);
   const accepted=await this.admission.run(active.ticket.signal,async()=>await this.runtime.authorize(request)&&this.current(request,active));
   if(!accepted)this.close(request.token);return accepted;
  }catch{this.close(request.token);return false;}
  finally{bytes.fill(0);this.#inFlight=false;}
 }
 async receive(request:LiveRequest,input:TransportEvent,apply:(event:AuthorizedEvent)=>void):Promise<boolean>{
  const active=this.#active;
  if(!active||active.request!==request)return false;
  try{
   const event=active.budget.accept(input,active.ticket);
   await this.admission.run(active.ticket.signal,async()=>{
    if(!await this.runtime.authorize(request)||!this.current(request,active)||
     !this.revocation.consume(active.ticket,request.binding.fence,event.sequence))throw new Error('POLICY_DENIED');
    apply(event);
   });
   if(active.budget.complete)this.close(request.token);
   return true;
  }catch{this.close(request.token);return false;}
 }
 close(token?:string):void{
  const active=this.#active;
  if(active&&token&&active.request.token!==token)return;
  if(this.#opening&&token===this.#openingToken&&!active){this.revocation.finish(this.#opening);this.#opening=undefined;}
  if(active){
   this.#active=undefined;this.revocation.finish(active.ticket);
   try{active.channel.close();}catch{/* no reuse */}
  }
  if(token)this.runtime.grants.revoke(token);else{if(this.#opening)this.revocation.finish(this.#opening);this.#opening=undefined;this.runtime.grants.revokeAll();}
 }
}
