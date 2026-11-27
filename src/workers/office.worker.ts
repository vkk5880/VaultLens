import {z} from 'zod';
import {serveWorker} from '../core/contracts/worker-codec';
import {localBinaryCodec,unpackLocal,encodeResult} from '../core/knowledge/local-processing';
import {source} from '../core/contracts/domain';
import {columnType} from '../core/knowledge/dataset';
import {extractOffice,normalizeWorksheet} from '../core/knowledge/office-import';
const inspect=z.object({format:z.enum(['docx','xlsx'])}).strict();
const normalize=z.object({format:z.literal('xlsx'),sheet:z.string().min(1).max(256),source,hash:z.string().regex(/^[a-f0-9]{64}$/),
 timezone:z.literal('UTC'),columns:z.array(z.object({type:columnType,scale:z.number().int().min(0).max(18),unit:z.string().max(32).nullable(),currency:z.string().regex(/^[A-Z]{3}$/).nullable()}).strict()).min(1).max(256),
 acceptFormulaCache:z.boolean(),dateSystemConfirmed:z.literal(true),dateSystem:z.enum(['1900','1904']),confirmPartial:z.boolean()}).strict();
serveWorker(globalThis as unknown as Parameters<typeof serveWorker>[0],localBinaryCodec,async(packet,ctx)=>{
 const {metadata,bytes}=unpackLocal(packet);
 const check=()=>{if(ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('CANCELLED');};
 const simple=inspect.safeParse(metadata);if(simple.success)return encodeResult(extractOffice(bytes,simple.data.format,check));
 const input=normalize.parse(metadata),hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(bytes))),b=>b.toString(16).padStart(2,'0')).join('');
 if(hash!==input.hash)throw new Error('STALE_OPERATION');
 const workbook=extractOffice(bytes,'xlsx',check);if(workbook.kind!=='xlsx'||workbook.dateSystem!==input.dateSystem)throw new Error('INVALID_INPUT');
 const sheet=workbook.sheets.find(s=>s.name===input.sheet);if(!sheet)throw new Error('INVALID_INPUT');
 return encodeResult(normalizeWorksheet(sheet,input));
});
