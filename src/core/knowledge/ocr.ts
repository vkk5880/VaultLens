import {inspectImage} from './attachment-policy';
import type {ImageMime} from './attachment-policy';
import {createWorker,OEM} from 'tesseract.js';
export interface OcrAssets{workerPath:string;corePath:string;langPath:string;language:string;current():boolean}
function localAsset(path:string){
 if(!path||path.trim()!==path)throw new Error('POLICY_DENIED');
 const u=new URL(path,location.origin);
 if(u.origin!==location.origin||u.username||u.password||u.search||u.hash||!u.pathname.startsWith('/')||u.pathname==='/')throw new Error('POLICY_DENIED');
 return u.href;
}
async function verifyInstalledAsset(url:string,signal:AbortSignal){
 if(typeof fetch!=='function')return;
 let res:Response;
 try{
  res=await fetch(url,{method:'HEAD',signal});
  if(res.status===405)res=await fetch(url,{method:'GET',signal});
 }catch{
  if(signal.aborted)throw new Error('CANCELLED');
  throw new Error('MODEL_UNAVAILABLE');
 }
 const contentType=(res.headers.get('content-type')??'').toLowerCase();
 if(!res.ok||contentType.includes('text/html'))throw new Error('MODEL_UNAVAILABLE');
}
/** Call only in an authorized isolated job with verified locally installed OCR assets. */
export async function recognizeLocalImage(bytes:Uint8Array,mime:ImageMime,assets:OcrAssets,signal:AbortSignal){
 if(!assets.current()||signal.aborted||! /^[a-z]{3}(?:\+[a-z]{3}){0,2}$/.test(assets.language))throw new Error('MODEL_UNAVAILABLE');
 const image=inspectImage(bytes,mime);
 if(image.width*image.height>20_000_000)throw new Error('QUOTA');
 const workerPath=localAsset(assets.workerPath),corePath=localAsset(assets.corePath),langPath=localAsset(assets.langPath);
 const combined=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
 await verifyInstalledAsset(workerPath,combined);
 if(/\.(?:js|mjs|wasm)$/i.test(corePath))await verifyInstalledAsset(corePath,combined);
 let worker:Awaited<ReturnType<typeof createWorker>>|undefined;
 const abort=()=>{if(worker)void worker.terminate().catch(()=>{});};
 combined.addEventListener('abort',abort,{once:true});
 try{
  worker=await createWorker(assets.language,OEM.LSTM_ONLY,{workerPath,
   corePath,langPath,workerBlobURL:false,cacheMethod:'none',logger:()=>{}});
  if(combined.aborted||!assets.current())throw new Error('CANCELLED');
  const result=await worker.recognize(new Blob([new Uint8Array(bytes)],{type:mime}));
  if(combined.aborted||!assets.current())throw new Error('STALE_OPERATION');
  const text=result.data.text.normalize('NFC').replace(/\r\n?/g,'\n');
  if(text.length>131072||new TextEncoder().encode(text).length>131072)throw new Error('QUOTA');
  const confidence=result.data.confidence;
  if(!Number.isFinite(confidence)||confidence<0||confidence>100)throw new Error('INVALID_INPUT');
  return {text,confidence,uncertain:true as const,source:'image' as const};
 }finally{combined.removeEventListener('abort',abort);if(worker)await worker.terminate().catch(()=>{});}
}
