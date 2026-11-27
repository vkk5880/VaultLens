export type AgentState='IDLE'|'CLASSIFY'|'PLAN'|'VALIDATE'|'AUTHORIZE'|'EXECUTE'|'SYNTHESIZE'|'COMPLETE'|'BLOCKED'|'FAILED'|'CANCELLED';
const transitions:Partial<Record<AgentState,readonly AgentState[]>>={
 IDLE:['CLASSIFY'],CLASSIFY:['PLAN'],PLAN:['VALIDATE','SYNTHESIZE'],VALIDATE:['AUTHORIZE','PLAN','SYNTHESIZE'],
 AUTHORIZE:['EXECUTE','PLAN'],EXECUTE:['PLAN','SYNTHESIZE'],SYNTHESIZE:['COMPLETE'],
};
export class AgentLifecycle{
 #state:AgentState='IDLE';
 get state(){return this.#state;}
 move(next:AgentState){
  if(!transitions[this.#state]?.includes(next)&&
   !(transitions[this.#state]&&['BLOCKED','FAILED','CANCELLED'].includes(next)))throw new Error('INVALID_INPUT');
  this.#state=next;
 }
}
