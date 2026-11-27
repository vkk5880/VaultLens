import {z} from 'zod';
import {validOffsets} from '../contracts/domain';
import {publicUrl} from './public-web-tools';

const link=z.object({url:z.string().max(2048).refine(publicUrl),title:z.string().max(256)}).strict();
const segment=z.object({start:z.number().int().min(0),end:z.number().int().positive(),chunks:z.array(z.number().int().min(0)).min(1).max(20)}).strict();
const schema=z.object({feature:z.enum(['search','url-context']),text:z.string().min(1).max(32768),
 sources:z.array(link).min(1).max(64),segments:z.array(segment).min(1).max(128),
 searchWidget:z.string().min(1).max(32768).optional(),
 retrieved:z.array(z.string().max(2048).refine(publicUrl)).max(8).optional()}).strict();
export type GroundedDisplay=Readonly<z.infer<typeof schema>&{channel:'ephemeral-display-only'}>;
/** Provider widget content is opaque data, never injected into the document here. */
export function groundedDisplay(input:unknown,approvedUrls:readonly string[],compliantDisplay:boolean):GroundedDisplay|null{
 if(!compliantDisplay)return null;
 const parsed=schema.safeParse(input);if(!parsed.success)return null;
 const value=parsed.data;
 if(value.segments.some(s=>!validOffsets(value.text,s.start,s.end)||s.chunks.some(index=>index>=value.sources.length)))return null;
 if(value.feature==='search'&&!value.searchWidget)return null;
 if(value.feature==='url-context'&&(!value.retrieved?.length||value.retrieved.some(url=>!approvedUrls.includes(url))||
  value.sources.some(s=>!value.retrieved?.includes(s.url))))return null;
 return Object.freeze({...value,channel:'ephemeral-display-only' as const});
}
