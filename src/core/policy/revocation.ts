import type {OperationContext} from '../contracts/runtime';
import type {RuntimeFence} from './epoch';
import {activeOperation,sameFence} from './epoch';

export type RequestTicket=Readonly<{id:string;context:OperationContext;fence:RuntimeFence;signal:AbortSignal;deadline:number}>;
type Pending={ticket:RequestTicket;controller:AbortController;lastSequence:number;dispose:()=>void};
export class Revocation {
 #pending=new Map<string,Pending>();
 start(context:OperationContext,fence:RuntimeFence,expires=context.deadline):RequestTicket {
  const deadline=Math.min(context.deadline,expires);
  if(!Number.isFinite(deadline)||deadline<=performance.now()||this.#pending.size>=16||!activeOperation(context,fence))throw new Error('POLICY_DENIED');
  const controller=new AbortController();
  const abort=()=>controller.abort();
  context.signal.addEventListener('abort',abort,{once:true});
  const timer=setTimeout(abort,Math.max(0,deadline-performance.now()));
  const ticket=Object.freeze({id:crypto.randomUUID(),context,fence:Object.freeze({...fence}),signal:controller.signal,deadline});
  this.#pending.set(ticket.id,{ticket,controller,lastSequence:-1,dispose:()=>{
   clearTimeout(timer);context.signal.removeEventListener('abort',abort);
  }});
  if(context.signal.aborted)controller.abort();
  return ticket;
 }
 current(ticket:RequestTicket,fence:RuntimeFence):boolean{
  return this.#pending.get(ticket.id)?.ticket===ticket&&!ticket.signal.aborted&&
   performance.now()<ticket.deadline&&sameFence(ticket.fence,fence)&&activeOperation(ticket.context,fence);
 }
 /** An effect may consume a sequence only once, in increasing order. */
 consume(ticket:RequestTicket,fence:RuntimeFence,sequence:number):boolean{
  const pending=this.#pending.get(ticket.id);
  if(!pending||!this.current(ticket,fence)||!Number.isSafeInteger(sequence)||sequence!==pending.lastSequence+1)return false;
  pending.lastSequence=sequence;return true;
 }
 finish(ticket:RequestTicket):void{
  const pending=this.#pending.get(ticket.id);
  if(pending?.ticket!==ticket)return;
  this.#pending.delete(ticket.id);pending.dispose();pending.controller.abort();
 }
 revokeAll():void{for(const item of [...this.#pending.values()])this.finish(item.ticket);}
}
