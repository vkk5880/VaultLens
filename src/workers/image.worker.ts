import { z } from 'zod';
import { serveWorker } from '../core/contracts/worker-codec';
import { inspectImage } from '../core/knowledge/attachment-policy';
import { localBinaryCodec,unpackLocal,packLocal } from '../core/knowledge/local-processing';

const metadataSchema=z.object({mime:z.enum(['image/jpeg','image/png']),filename:z.string().max(256)}).strict();
const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
serveWorker(endpoint,localBinaryCodec,async(packet,context)=>{
 const {metadata,bytes}=unpackLocal(packet);
 const {mime,filename}=metadataSchema.parse(metadata);
 const original=inspectImage(bytes,mime,filename);
 const check=()=>{if(context.signal.aborted||performance.now()>=context.deadline)throw new Error('CANCELLED');};
 check();
 if(typeof createImageBitmap!=='function'||typeof OffscreenCanvas!=='function')throw new Error('MODEL_UNAVAILABLE');
 const bitmap=await createImageBitmap(new Blob([new Uint8Array(bytes)],{type:mime}),{imageOrientation:'from-image'});
 try{
  check();
  const rotated=original.orientation>=5;
  if(bitmap.width!==(rotated?original.height:original.width)||bitmap.height!==(rotated?original.width:original.height))throw new Error('INVALID_INPUT');
  let scale=Math.min(1,2048/Math.max(bitmap.width,bitmap.height));
  for(let attempt=0;attempt<9;attempt++){
   check();
   const width=Math.max(1,Math.floor(bitmap.width*scale)),height=Math.max(1,Math.floor(bitmap.height*scale));
   const canvas=new OffscreenCanvas(width,height),drawing=canvas.getContext('2d');
   if(!drawing)throw new Error('MODEL_UNAVAILABLE');
   try{
    drawing.drawImage(bitmap,0,0,width,height);
    const blob=await canvas.convertToBlob({type:mime,quality:0.82});
    check();
    // Existing DeviceAdapter permits at most 180,000 base64 characters.
    if(blob.size<=135000&&blob.type===mime){
     const output=new Uint8Array(await blob.arrayBuffer());
     const info=inspectImage(output,mime);
     if(info.width!==width||info.height!==height||info.orientation!==1)throw new Error('INVALID_INPUT');
     return packLocal(info,output);
    }
   }finally{canvas.width=0;canvas.height=0;}
   scale*=0.7;
  }
  throw new Error('QUOTA');
 }finally{bitmap.close();}
});
