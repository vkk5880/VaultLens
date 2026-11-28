import {z} from 'zod';
import {validOffsets} from '../contracts/domain';
import {publicUrl} from './public-web-tools';

function sourceLink(value:string){
 try{const url=new URL(value);return url.protocol==='https:'&&!url.username&&!url.password&&publicUrl(url.origin+'/');}catch{return false;}
}
const link=z.object({url:z.string().max(2048).refine(sourceLink),title:z.string().max(2048)}).strict();
const segment=z.object({start:z.number().int().min(0),end:z.number().int().positive(),chunks:z.array(z.number().int().min(0)).min(1).max(20)}).strict();
const schema=z.object({feature:z.enum(['search','url-context']),text:z.string().min(1).max(32768),
 sources:z.array(link).min(1).max(64),segments:z.array(segment).max(128),
 searchWidget:z.string().min(1).max(32768).optional(),
 retrieved:z.array(z.string().max(2048).refine(publicUrl)).max(8).optional()}).strict();
export type GroundedDisplay=Readonly<z.infer<typeof schema>&{channel:'ephemeral-display-only'}>;
/** Provider widget content is opaque data, never injected into the document here. */
export function groundedDisplay(input:unknown,approvedUrls:readonly string[],compliantDisplay:boolean):GroundedDisplay|null{
 if(!compliantDisplay)return null;
 const parsed=schema.safeParse(input);if(!parsed.success)return null;
 const value=parsed.data;
 if(value.segments.some(s=>!validOffsets(value.text,s.start,s.end)||s.chunks.some(index=>index>=value.sources.length)))return null;
 if(value.feature==='search'&&(!value.searchWidget||!value.segments.length||value.retrieved!==undefined||approvedUrls.length))return null;
 if(value.feature==='url-context'){
  const retrieved=value.retrieved;
  if(value.searchWidget||value.segments.length||!retrieved?.length||retrieved.length!==approvedUrls.length||
   new Set(retrieved).size!==retrieved.length||retrieved.some(url=>!approvedUrls.includes(url))||
   value.sources.length!==retrieved.length||new Set(value.sources.map(s=>s.url)).size!==retrieved.length||
   value.sources.some(s=>!retrieved.includes(s.url)))return null;
 }
 for(const source of value.sources)Object.freeze(source);
 for(const segment of value.segments){Object.freeze(segment.chunks);Object.freeze(segment);}
 Object.freeze(value.sources);Object.freeze(value.segments);if(value.retrieved)Object.freeze(value.retrieved);
 return Object.freeze({...value,channel:'ephemeral-display-only' as const});
}

/** Firebase JS Segment offsets are UTF-8 byte indices within the response part. */
export function byteSegment(text:string,start:number,end:number,expected:string):{start:number;end:number}|null{
 try{
  const bytes=new TextEncoder().encode(text);
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<=start||end>bytes.length)return null;
  const decode=new TextDecoder('utf-8',{fatal:true});
  const a=decode.decode(bytes.slice(0,start)).length,b=decode.decode(bytes.slice(0,end)).length;
  if(!validOffsets(text,a,b)||text.slice(a,b)!==expected)return null;return {start:a,end:b};
 }catch{return null;}
}
