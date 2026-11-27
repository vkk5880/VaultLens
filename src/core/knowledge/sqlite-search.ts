import {runTypedWorker} from '../contracts/worker-codec';
import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import {indexCodec} from './index-codec';
import type {IndexRequest} from './index-codec';
/** Host supplies an already-authorized exact corpus and current operation snapshot.
 * Persistent VFS and cloud/protected access remain disabled until the relevant gates pass.
 */
export async function searchSqlite(ctx:OperationContext,current:()=>OperationSnapshot,request:IndexRequest) {
 const ids=new Set(request.rows.map(row=>row.id));
 if(ids.size!==request.rows.length)throw new Error('INVALID_INPUT');
 const result=await runTypedWorker(()=>new Worker(new URL('../../workers/sqlite.worker.ts',import.meta.url),{type:'module'}),ctx,current,request,indexCodec);
 if(!result.ok)return result;
 if(result.value.results.some(row=>!ids.has(row.id)))throw new Error('INVALID_RESULT');
 return result;
}
