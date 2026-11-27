import { z } from 'zod';
import { serveWorker } from '../core/contracts/worker-codec';
import { source } from '../core/contracts/domain';
import { columnType,prepareDataset } from '../core/knowledge/dataset';
import { localBinaryCodec,unpackLocal,encodeResult } from '../core/knowledge/local-processing';
import { parseCsv } from '../core/tools/csv-parser';
const options=z.object({source,hash:z.string().regex(/^[a-f0-9]{64}$/),timezone:z.string().max(128),
 delimiter:z.enum([',',';','\t']),columns:z.array(z.object({type:columnType,scale:z.number().int().min(0).max(18),unit:z.string().min(1).max(32).nullable(),currency:z.string().regex(/^[A-Z]{3}$/).nullable()}).strict()).min(1).max(256),
 confirmPartial:z.boolean()}).strict();
const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
serveWorker(endpoint,localBinaryCodec,async(packet,ctx)=>{
 const {metadata,bytes}=unpackLocal(packet);
 const inspect=z.object({mode:z.literal('inspect'),delimiter:z.enum([',',';','\t'])}).strict().safeParse(metadata);
 if(inspect.success){
  const csv=parseCsv([bytes],inspect.data.delimiter,true);
  return encodeResult({header:csv.header,rows:csv.rows.length,rejected:csv.rejected});
 }
 const input=options.parse(metadata);
 const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),b=>b.toString(16).padStart(2,'0')).join('');
 if(hash!==input.hash)throw new Error('INVALID_INPUT');
 function* chunks(){
  for(let offset=0;offset<bytes.length;offset+=65536){
   if(ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('CANCELLED');
   yield bytes.subarray(offset,Math.min(bytes.length,offset+65536));
  }
 }
 const csv=parseCsv(chunks(),input.delimiter,input.confirmPartial);
 return encodeResult(prepareDataset(csv,input));
});
