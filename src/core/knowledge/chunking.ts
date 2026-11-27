import { validOffsets } from '../contracts/domain';
import { digestBytes } from '../storage/transactions';

export interface TextChunk { id:string; text:string; start:number; end:number; normalizedStart:number; normalizedEnd:number; hash:string }
export function normalizeWithSpans(original:string) {
 if(original.length>262144) throw new Error('INVALID_INPUT');
 const spans:{start:number;end:number}[]=[];
 let text='';
 const segments=new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(original);
 for(const part of segments) {
   const normalized=part.segment.normalize('NFC').replace(/\r\n?/g,'\n');
   text+=normalized;
   for(let i=0;i<normalized.length;i++) spans.push({start:part.index,end:part.index+part.segment.length});
 }
 return {text,spans};
}
export async function chunkText(original:string,sourceKey:string,words=400,overlap=50):Promise<TextChunk[]> {
 if(!Number.isInteger(words)||words<1||words>600||!Number.isInteger(overlap)||overlap<0||overlap>=words) throw new Error('INVALID_INPUT');
 const {text,spans}=normalizeWithSpans(original);
 const tokens=[...text.matchAll(/\S+/gu)];
 const chunks:TextChunk[]=[];
 for(let i=0;i<tokens.length;i+=words-overlap) {
   const first=tokens[i]!, last=tokens[Math.min(i+words,tokens.length)-1]!;
   const normalizedStart=first.index!, normalizedEnd=last.index!+last[0].length;
   const start=spans[normalizedStart]!.start, end=spans[normalizedEnd-1]!.end;
   if(!validOffsets(original,start,end)) throw new Error('INVALID_INPUT');
   const chunk=text.slice(normalizedStart,normalizedEnd);
   const hash=await digestBytes(new TextEncoder().encode(chunk));
   const id=await digestBytes(new TextEncoder().encode(JSON.stringify([sourceKey,start,end,hash])));
   chunks.push({id,text:chunk,start,end,normalizedStart,normalizedEnd,hash});
   if(i+words>=tokens.length) break;
 }
 return chunks;
}
