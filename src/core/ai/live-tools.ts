import {toolArguments} from './schemas';
import type {ToolRegistry} from '../tools/registry';
import {abortable} from '../policy/stream';
type ReadTool='search_memory'|'get_record'|'list_related'|'query_records'|'calculate';
const allowed=new Set<string>(['search_memory','get_record','list_related','query_records','calculate']);
export class LiveToolBudget{
 #seen=new Set<string>();#cancelled=false;
 reserve(id:string){if(this.#cancelled||!/^[A-Za-z0-9_.:-]{1,128}$/.test(id)||this.#seen.has(id)||this.#seen.size>=8)throw new Error('POLICY_DENIED');this.#seen.add(id);}
 cancel(){this.#cancelled=true;this.#seen.clear();}
 get active(){return !this.#cancelled;}
}
/** Preparation only. No transport or generic denial is sent from this class.
 * The supplied registry must already be scoped to independently public records.
 * A separate broker-authorized tool-response operation is required before dispatch. */
export async function prepareLiveTool(budget:LiveToolBudget,registry:ToolRegistry,call:{id:string;name:string;args:unknown},signal:AbortSignal,current:()=>boolean,review:(exactResult:string,signal:AbortSignal)=>Promise<boolean>){
 if(signal.aborted||!current()||!allowed.has(call.name))throw new Error('POLICY_DENIED');
 budget.reserve(call.id);
 const name=call.name as ReadTool,args=toolArguments[name].safeParse(call.args);if(!args.success)throw new Error('INVALID_INPUT');
 const lease=AbortSignal.any([signal,AbortSignal.timeout(10000)]);
 const valid=()=>budget.active&&!lease.aborted&&current();
 const result=await abortable(registry.execute(name,args.data),lease);
 if(!valid()||result.status!=='ok')throw new Error('POLICY_DENIED');
 const exact=JSON.stringify({id:call.id,name,result:result.value});
 if(new TextEncoder().encode(exact).length>32768||!await abortable(review(exact,lease),lease)||!valid()||!await registry.current())throw new Error('POLICY_DENIED');
 return exact;
}
