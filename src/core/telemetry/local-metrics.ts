const events=['local','cloud','tool','config','storage'] as const;
const outcomes=['success','denied','cancelled','failed','timeout'] as const;
type Event=typeof events[number];
type Outcome=typeof outcomes[number];
type Counter={count:number;totalMs:number};
/** Fixed cardinality, no identifiers, arbitrary strings, content or persistence. */
export class LocalMetrics {
 #counts=new Map<string,Counter>();
 record(event:Event,outcome:Outcome,durationMs:number):void{
  if(!events.includes(event)||!outcomes.includes(outcome)||!Number.isFinite(durationMs)||durationMs<0||durationMs>900000)return;
  const key=event+':'+outcome, old=this.#counts.get(key)??{count:0,totalMs:0};
  this.#counts.set(key,{count:Math.min(1000000,old.count+1),totalMs:Math.min(900000000000,old.totalMs+Math.round(durationMs))});
 }
 snapshot():Readonly<Record<string,Readonly<Counter>>>{
  return Object.freeze(Object.fromEntries([...this.#counts].map(([key,value])=>[key,Object.freeze({...value})])));
 }
 clear():void{this.#counts.clear();}
}
