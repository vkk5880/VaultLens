/** Conservative local Markdown subset. Text is never interpreted as HTML or a URL. */
export type SafeBlock =
 | {kind:'paragraph'|'code';text:string}
 | {kind:'heading';level:number;text:string}
 | {kind:'list';ordered:boolean;items:string[]}
 | {kind:'table';header:string[];rows:string[][]};

const LIMIT=131072;
const fence=/^ {0,3}(`{3,}|~{3,})[^\n]*$/;
const heading=/^ {0,3}(#{1,6})\s+(.+)$/;
const list=/^ {0,3}([-+*]|\d{1,9}\.)\s+(.+)$/;
function cells(line:string):string[] {
 return line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(cell=>cell.trim());
}
function tableHeader(line:string,next:string):string[]|null {
 if(!line.includes('|')||!next.includes('|'))return null;
 const head=cells(line),separator=cells(next);
 return head.length>1&&head.length<=32&&head.length===separator.length&&
  separator.every(cell=>/^:?-{3,}:?$/.test(cell))?head:null;
}
export function parseSafeMarkdown(value:string):SafeBlock[]|null {
 if(typeof value!=='string'||value.length>LIMIT)return null;
 const lines=value.replace(/\r\n?/g,'\n').split('\n');
 if(lines.length>4096)return [{kind:'paragraph',text:value}];
 const blocks:SafeBlock[]=[];
 for(let i=0;i<lines.length;){
  const line=lines[i]!;
  if(!line.trim()){i++;continue;}
  const start=fence.exec(line);
  if(start){
   const delimiter=start[1]!,body:string[]=[];i++;
   while(i<lines.length){
    const candidate=lines[i++]!;
    const close=candidate.trim();
    if(close.length>=delimiter.length&&[...close].every(c=>c===delimiter[0]))break;
    body.push(candidate);
   }
   blocks.push({kind:'code',text:body.join('\n')});continue;
  }
  const h=heading.exec(line);
  if(h){blocks.push({kind:'heading',level:h[1]!.length,text:h[2]!});i++;continue;}
  const header=tableHeader(line,lines[i+1]??'');
  if(header){
   const rows:string[][]=[];i+=2;
   while(i<lines.length&&lines[i]!.includes('|')&&rows.length<256){
    const row=cells(lines[i]!);if(row.length!==header.length)break;
    rows.push(row);i++;
   }
   blocks.push({kind:'table',header,rows});continue;
  }
  const item=list.exec(line);
  if(item){
   const ordered=item[1]!.endsWith('.'),items:string[]=[];
   while(i<lines.length){
    const match=list.exec(lines[i]!);
    if(!match||match[1]!.endsWith('.')!==ordered)break;
    items.push(match[2]!);i++;
   }
   blocks.push({kind:'list',ordered,items});continue;
  }
  const paragraph=[line];i++;
  while(i<lines.length&&lines[i]!.trim()&&!fence.test(lines[i]!)&&!heading.test(lines[i]!)&&
    !list.test(lines[i]!)&&!tableHeader(lines[i]!,lines[i+1]??''))paragraph.push(lines[i++]!);
  blocks.push({kind:'paragraph',text:paragraph.join('\n')});
 }
 return blocks;
}
