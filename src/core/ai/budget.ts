import {remainingMs} from '../contracts/runtime';
import type {OperationContext} from '../contracts/runtime';
export class InferenceBudget{
 #rounds=0;#attempts=0;#bytes=0;#repairs=0;#dispatches=0;#seen=new Set<string>();
 constructor(readonly context:OperationContext){}
 check(reserve=0){
  if(this.context.signal.aborted)throw new Error('CANCELLED');
  if(remainingMs(this.context)<=reserve)throw new Error('TIMEOUT');
 }
 stepTimeout(cloud:boolean,synthesis=false){
  this.check(synthesis?0:20000);return Math.min(cloud?45000:60000,remainingMs(this.context)-(synthesis?0:20000));
 }
 round(){this.check(20000);if(this.#rounds>=4)throw new Error('QUOTA');this.#rounds++;}
 attempt(key:string,transient=false){
  this.check(20000);if(this.#attempts>=8)throw new Error('QUOTA');this.#attempts++;
  if(this.#seen.has(key)&&!transient)return false;this.#seen.add(key);return true;
 }
 repair(){this.check(20000);if(this.#repairs>=1)return false;this.#repairs++;return true;}
 dispatch(synthesis=false){this.check(synthesis?0:20000);if(this.#dispatches>=7)throw new Error('QUOTA');this.#dispatches++;}
 evidence(value:unknown){this.check();const size=new TextEncoder().encode(JSON.stringify(value)).length;
  if(this.#bytes+size>32768)return false;this.#bytes+=size;return true;}
 snapshot(){return Object.freeze({rounds:this.#rounds,attempts:this.#attempts,bytes:this.#bytes,repairs:this.#repairs,dispatches:this.#dispatches});}
 clear(){this.#seen.clear();}
}
