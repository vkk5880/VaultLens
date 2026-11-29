import './pdf-worker-shim';
import { WorkerMessageHandler } from 'pdfjs-dist/build/pdf.worker.mjs';
import { getDocument,GlobalWorkerOptions } from 'pdfjs-dist';
import { serveWorker } from '../core/contracts/worker-codec';
import { localBinaryCodec,unpackLocal,encodeResult } from '../core/knowledge/local-processing';
import { z } from 'zod';
const selection=z.object({start:z.number().int().min(1).max(100),end:z.number().int().min(1).max(100)}).strict();
(globalThis as {pdfjsWorker?:unknown}).pdfjsWorker={WorkerMessageHandler};
GlobalWorkerOptions.workerSrc='pdfjs-fake-worker';
GlobalWorkerOptions.workerPort=null;
const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
serveWorker(endpoint,localBinaryCodec,async(packet,ctx)=>{
 const {metadata,bytes}=unpackLocal(packet),{start,end}=selection.parse(metadata);
 if(start>end||new TextDecoder().decode(bytes.subarray(0,5))!=='%PDF-')throw new Error('INVALID_INPUT');
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),b=>b.toString(16).padStart(2,'0')).join('');
 const options={data:new Uint8Array(bytes),disableAutoFetch:true,disableStream:true,disableRange:true,
  useWorkerFetch:false,useSystemFonts:false,disableFontFace:true,useWasm:false,isEvalSupported:false,
  disableWorkerRendering:true,stopAtErrors:true,enableXfa:false,verbosity:0};
 GlobalWorkerOptions.workerSrc='pdfjs-fake-worker';
 GlobalWorkerOptions.workerPort=null;
 const loading=getDocument(options);
 const stop=()=>{void loading.destroy().catch(()=>{});};
 ctx.signal.addEventListener('abort',stop,{once:true});
 const check=()=>{if(ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('CANCELLED');};
 const encoder=new TextEncoder();
 try{
  const doc=await loading.promise;check();
  if(doc.numPages<1)throw new Error('INVALID_INPUT');
  if(doc.numPages>100||end>doc.numPages)throw new Error('QUOTA');
  const pages:{page:number;text:string}[]=[],missing:number[]=[];
  let chars=0,totalBytes=0;
  for(let n=start;n<=end;n++){
   check();
   let text='';
   try{
    const page=await doc.getPage(n);
    try{
     const reader=page.streamTextContent().getReader();
     try{
      for(;;){
       check();const part=await reader.read();if(part.done)break;
       for(const item of part.value.items){
        if(!('str' in item))continue;
        const piece=item.str+(item.hasEOL?'\n':' ');
        chars+=piece.length;totalBytes+=encoder.encode(piece).length;
        if(chars>131072||totalBytes>131072)throw new Error('QUOTA');
        text+=piece;
       }
      }
     }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
    }finally{page.cleanup();}
   }catch(error){
    if(ctx.signal.aborted||(error instanceof Error&&['QUOTA','CANCELLED'].includes(error.message)))throw error;
    missing.push(n);continue;
   }
   pages.push({page:n,text:text.normalize('NFC').replace(/\r\n?/g,'\n')});
  }
  check();
  const partial=pages.length!==doc.numPages;
  return encodeResult({hash,parserVersion:1,originalPages:doc.numPages,pages,missing,partial,
   status:!pages.some(p=>p.text.trim())?'no-text':partial?'partial':'text'});
 }finally{
  ctx.signal.removeEventListener('abort',stop);
  await loading.destroy().catch(()=>{});
 }
});
