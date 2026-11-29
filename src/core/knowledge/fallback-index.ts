import MiniSearch from 'minisearch';
import type { NormalRecord } from '../storage/schema';

export function tokenize(value:string):string[] {
 return (value.normalize('NFC').toLocaleLowerCase('und').match(/[\p{L}\p{M}\p{N}_]+/gu)??[]).slice(0,10000);
}
export function recordText(record:NormalRecord):string {
 const fields=record.payload.fields as {text?:unknown}|undefined;
 return typeof fields?.text==='string'?fields.text:'';
}
function recordMeta(record:NormalRecord):string {
 const fields=record.payload.fields as Record<string,unknown>|undefined;
 if(!fields)return '';
 const parts:string[]=[];
 for(const key of ['subject','predicate','value','name','email','phone','vendor','status'] as const){
  const val=fields[key];
  if(typeof val==='string'&&val)parts.push(val);
 }
 return parts.join(' ');
}
/** Build only from the already authorized, exact query corpus; never postfilter a wider index. */
export function searchExactCorpus(records:readonly NormalRecord[],query:string):{id:string;score:number}[] {
 if(records.length>1000||query.length>512)throw new Error('INVALID_INPUT');
 const tokens=tokenize(query);
 if(!tokens.length)return records.map(record=>({id:record.metadata.id,score:0}));
 const index=new MiniSearch<{id:string;title:string;text:string;tags:string;meta:string}>({
   fields:['title','text','tags','meta'],tokenize,searchOptions:{combineWith:'AND',prefix:false,fuzzy:false},
 });
 try {
   index.addAll(records.map(r=>({id:r.metadata.id,title:r.payload.title,text:recordText(r),tags:r.payload.tags.join(' '),meta:recordMeta(r)})));
   const normalized=tokens.join(' ');
   const exact=index.search(normalized);
   if(exact.length>0)return exact.map(result=>({id:String(result.id),score:result.score}));
   const relaxedAnd=index.search(normalized,{combineWith:'AND',prefix:true,fuzzy:0.2});
   if(relaxedAnd.length>0)return relaxedAnd.map(result=>({id:String(result.id),score:result.score}));
   if(tokens.length>1){
    const relaxedOr=index.search(normalized,{combineWith:'OR',prefix:true,fuzzy:0.2});
    return relaxedOr.map(result=>({id:String(result.id),score:result.score}));
   }
   return [];
 } finally {index.removeAll();}
}
