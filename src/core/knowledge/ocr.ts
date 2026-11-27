import {inspectImage} from './attachment-policy';
import type {ImageMime} from './attachment-policy';
import {createWorker,OEM} from 'tesseract.js';
export interface OcrAssets{workerPath:string;corePath:string;langPath:string;language:string;current():boolean}
function localAsset(path:string){
 const u=new URL(path,location.origin);
 if(u.origin!==location.origin||u.username||u.password||u.search||u.hash||!u.pathname.startsWith('/'))throw new Error('POLICY_DENIED');
 return u.href;
}
/** Call only in an authorized isolated job with verified locally installed OCR assets. */
export async function recognizeLocalImage(bytes:Uint8Array,mime:ImageMime,assets:OcrAssets,signal:AbortSignal){
 if(!assets.current()||signal.aborted||! /^[a-z]{3}(?:\+[a-z]{3}){0,2}$/.test(assets.language))throw new Error('MODEL_UNAVAILABLE');
 const image=inspectImage(bytes,mime);
 if(image.width*image.height>20_000_000)throw new Error('QUOTA');
 const combined=AbortSignal.any([signal,AbortSignal.timeout(30000)]);
 let worker:Awaited<ReturnType<typeof createWorker>>|undefined;
 const abort=()=>{if(worker)void worker.terminate().catch(()=>{});};
 combined.addEventListener('abort',abort,{once:true});
 try{
  worker=await createWorker(assets.language,OEM.LSTM_ONLY,{workerPath:localAsset(assets.workerPath),
   corePath:localAsset(assets.corePath),langPath:localAsset(assets.langPath),workerBlobURL:false,cacheMethod:'none',logger:()=>{}});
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
