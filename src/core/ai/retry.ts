import {remainingMs} from '../contracts/runtime';
import type {OperationContext} from '../contracts/runtime';
export type RetryFailure=Readonly<{status:number;dispatched:boolean;partial:boolean;retryAfterMs?:number}>;
/** Only a known pre-dispatch failure can be retried automatically. Every attempt
 * still requires a fresh host admission; ambiguous SDK failures are terminal. */
export function retryDelay(ctx:OperationContext,error:RetryFailure,retries:number,random=Math.random):number|null{
 if(ctx.signal.aborted||!Number.isInteger(retries)||retries<0||retries>=2||error.dispatched||error.partial||
  ![408,429,500,502,503,504].includes(error.status))return null;
 const hint=error.retryAfterMs??0;
 if(!Number.isFinite(hint)||hint<0||hint>30000)return null;
 const jitter=Math.max(0,Math.min(1,random()));
 const delay=Math.max(hint,Math.round(250*2**retries*(0.5+jitter)));
 return remainingMs(ctx)>delay+20000?delay:null;
}
export class QuotaCircuit{
 #until=new Map<string,number>();
 constructor(private readonly now=()=>performance.now()){}
 private key(project:string,backend:string,model:string){return JSON.stringify([project,backend,model]);}
 blocked(project:string,backend:string,model:string){
  const key=this.key(project,backend,model),until=this.#until.get(key);
  if(until===undefined)return false;
  if(until<=this.now()){this.#until.delete(key);return false;}
  return true;
 }
 trip(project:string,backend:string,model:string,status:number,retryAfterMs=0){
  if(status!==429)return;
  for(const [key,until] of this.#until)if(until<=this.now())this.#until.delete(key);
  const key=this.key(project,backend,model);
  if(!this.#until.has(key)&&this.#until.size>=64)throw new Error('QUOTA');
  const delay=Number.isFinite(retryAfterMs)?Math.max(30000,Math.min(300000,retryAfterMs)):30000;
  this.#until.set(key,Math.max(this.#until.get(key)??0,this.now()+delay));
 }
 clear(){this.#until.clear();}
}
