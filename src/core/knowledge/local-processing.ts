import { isCurrent,remainingMs } from '../contracts/runtime';
import type { OperationContext,OperationSnapshot } from '../contracts/runtime';
import type { WorkerCodec } from '../contracts/worker-codec';
import { runTypedWorker } from '../contracts/worker-codec';

export const IMPORT_BYTES=15*1024*1024;
export const RESULT_BYTES=8*1024*1024;
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
export function packLocal(metadata:unknown,bytes:Uint8Array):ArrayBuffer{
 const header=encoder.encode(JSON.stringify(metadata));
 if(header.length<1||header.length>65536||bytes.length>IMPORT_BYTES)throw new Error('QUOTA');
 const buffer=new ArrayBuffer(4+header.length+bytes.length);
 new DataView(buffer).setUint32(0,header.length);
 const view=new Uint8Array(buffer);view.set(header,4);view.set(bytes,4+header.length);
 return buffer;
}
export function unpackLocal(value:ArrayBuffer):{metadata:unknown;bytes:Uint8Array}{
 if(value.byteLength<6||value.byteLength>IMPORT_BYTES+65540)throw new Error('INVALID_INPUT');
 const length=new DataView(value).getUint32(0);
 if(length<1||length>65536||4+length>=value.byteLength)throw new Error('INVALID_INPUT');
 return {metadata:JSON.parse(decoder.decode(new Uint8Array(value,4,length))),bytes:new Uint8Array(value,4+length)};
}
export function encodeResult(value:unknown):ArrayBuffer{
 const text=JSON.stringify(value);
 if(text.length>RESULT_BYTES)throw new Error('QUOTA');
 const bytes=encoder.encode(text);
 if(bytes.length>RESULT_BYTES)throw new Error('QUOTA');
 const out=new ArrayBuffer(bytes.length);
 new Uint8Array(out).set(bytes);
 return out;
}
export function decodeResult(value:ArrayBuffer):unknown{
 if(value.byteLength<1||value.byteLength>RESULT_BYTES)throw new Error('QUOTA');
 return JSON.parse(decoder.decode(value));
}
export const localBinaryCodec:WorkerCodec<ArrayBuffer,ArrayBuffer>={
 limits:{jsonBytes:262144,binaryBytes:IMPORT_BYTES+65540},
 request:(v):v is ArrayBuffer=>v instanceof ArrayBuffer&&v.byteLength>=6&&v.byteLength<=IMPORT_BYTES+65540,
 result:(v):v is ArrayBuffer=>v instanceof ArrayBuffer&&v.byteLength>0&&v.byteLength<=RESULT_BYTES,
};
/** Shared origin-wide parser/analytics lease. Unsupported coordination is denied. */
export async function runLocalProcessing(
 ctx:OperationContext,current:()=>OperationSnapshot,authorize:()=>Promise<boolean>,
 createWorker:()=>Worker,prepare:()=>Promise<ArrayBuffer>,timeout:10000|30000,
){
 if(!navigator.locks||!isCurrent(ctx,current()))throw new Error('POLICY_DENIED');
 return navigator.locks.request('vaultlens:local-processing',{mode:'exclusive',ifAvailable:true},async lock=>{
  if(!lock)throw new Error('CONFLICT');
  if(!await authorize()||!isCurrent(ctx,current()))throw new Error('POLICY_DENIED');
  const controller=new AbortController();
  const abort=()=>controller.abort();
  ctx.signal.addEventListener('abort',abort,{once:true});
  const budget=Math.min(timeout,remainingMs(ctx));
  if(budget<=0||ctx.signal.aborted){ctx.signal.removeEventListener('abort',abort);throw new Error('CANCELLED');}
  const timer=setTimeout(abort,budget);
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('vaultlens:policy-invalidated'):undefined;
  if(channel)channel.onmessage=abort;
  const job={...ctx,signal:controller.signal,deadline:Math.min(ctx.deadline,performance.now()+budget)};
  try{
   const packet=await prepare();
   if(!isCurrent(job,current())||!await authorize())throw new Error('STALE_OPERATION');
   const result=await runTypedWorker(createWorker,job,current,packet,localBinaryCodec);
   if(!result.ok)throw new Error(result.error.code);
   if(!await authorize()||!isCurrent(job,current()))throw new Error('STALE_OPERATION');
   return result.value;
  }finally{channel?.close();clearTimeout(timer);ctx.signal.removeEventListener('abort',abort);controller.abort();}
 });
}
