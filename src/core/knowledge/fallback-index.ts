import MiniSearch from 'minisearch';
import type { NormalRecord } from '../storage/schema';

export function tokenize(value:string):string[] {
 return (value.normalize('NFC').toLocaleLowerCase('und').match(/[\p{L}\p{M}\p{N}_]+/gu)??[]).slice(0,10000);
}
export function recordText(record:NormalRecord):string {
 const fields=record.payload.fields as {text:string};
 return fields.text;
}
/** Build only from the already authorized, exact query corpus; never postfilter a wider index. */
export function searchExactCorpus(records:readonly NormalRecord[],query:string):{id:string;score:number}[] {
 if(records.length>1000||query.length>512)throw new Error('INVALID_INPUT');
 const tokens=tokenize(query);
 if(!tokens.length)return records.map(record=>({id:record.metadata.id,score:0}));
 const index=new MiniSearch<{id:string;title:string;text:string;tags:string}>({
   fields:['title','text','tags'],tokenize,searchOptions:{combineWith:'AND',prefix:false,fuzzy:false},
 });
 try {
   index.addAll(records.map(r=>({id:r.metadata.id,title:r.payload.title,text:recordText(r),tags:r.payload.tags.join(' ')})));
   return index.search(tokens.join(' ')).map(result=>({id:String(result.id),score:result.score}));
 } finally {index.removeAll();}
}
