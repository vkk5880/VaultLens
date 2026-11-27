import {z} from 'zod';
import {serveWorker} from '../core/contracts/worker-codec';
import {localBinaryCodec,unpackLocal,encodeResult} from '../core/knowledge/local-processing';
import {extractOffice} from '../core/knowledge/office-import';
const options=z.object({format:z.enum(['docx','xlsx'])}).strict();
serveWorker(globalThis as unknown as Parameters<typeof serveWorker>[0],localBinaryCodec,async(packet,ctx)=>{
 const {metadata,bytes}=unpackLocal(packet),{format}=options.parse(metadata);
 const check=()=>{if(ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('CANCELLED');};
 return encodeResult(extractOffice(bytes,format,check));
});
