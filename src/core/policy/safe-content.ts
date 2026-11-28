/** Conservative local Markdown subset. Text is never interpreted as HTML or a URL. */
export type SafeBlock =
 | {kind:'paragraph'|'code';text:string}
 | {kind:'heading';level:number;text:string}
 | {kind:'list';ordered:boolean;items:string[]}
 | {kind:'table';header:string[];rows:string[][]};

export const SAFE_MARKDOWN_LIMIT=131072;
const LIMIT=SAFE_MARKDOWN_LIMIT;
const fence=/^ {0,3}(`{3,}|~{3,})[^\n]*$/;
const heading=/^ {0,3}(#{1,6})\s+(.+)$/;
const list=/^ {0,3}([-+*]|\d{1,9}\.)\s+(.+)$/;
const unsafeHtml=/<\/?[a-zA-Z!]/;
const unsafeScheme=/(?:javascript|vbscript|data|file|blob):/i;
const markdownLinkOrImage=/!?\[[^\]]*\]\([^)]*\)/;
const unsafeMermaidDirective=/%%\{|\bclick\s+\S|\bhref\s+/i;
const unsafeMathMacro=/\\(?:href|url|htmlClass|htmlStyle|htmlData|htmlId|includegraphics|def|gdef|edef|xdef|let|catcode)\b/i;

export function isSafeMermaidSource(source:string):boolean {
 return source.length<=4096&&!unsafeMermaidDirective.test(source)&&!unsafeHtml.test(source)&&
  !unsafeScheme.test(source)&&!/https?:\/\//i.test(source);
}
export function isSafeMathSource(source:string):boolean {
 return source.length<=2048&&!unsafeMathMacro.test(source)&&!unsafeHtml.test(source)&&!unsafeScheme.test(source);
}
/** Strict fail-closed gate for enhanced local Streamdown rendering; any unsafe construct forces literal fallback. */
export function canUseStreamdown(value:string):boolean {
 if(typeof value!=='string'||!value.length||value.length>LIMIT)return false;
 const lines=value.replace(/\r\n?/g,'\n').split('\n');
 if(lines.length>4096)return false;
 if(unsafeHtml.test(value)||unsafeScheme.test(value)||markdownLinkOrImage.test(value)||
  unsafeMermaidDirective.test(value)||unsafeMathMacro.test(value))return false;
 return true;
}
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

export type SafeInline={kind:'text'|'strong'|'emphasis'|'code';text:string};
/** Restricted inline formatting; URL and HTML-like input is always literal. */
export function safeInline(text:string):SafeInline[]{
 if(text.length>8192||/[<>\[\]]/.test(text))return [{kind:'text',text}];
 const matches=/\x60([^\x60\n]+)\x60|\*\*([^*\n]+)\*\*|\*([^*\n]+)\*/g;
 const result:SafeInline[]=[];let offset=0;
 for(const match of text.matchAll(matches)){
  const index=match.index;
  if(index>offset)result.push({kind:'text',text:text.slice(offset,index)});
  result.push({kind:match[1]!==undefined?'code':match[2]!==undefined?'strong':'emphasis',text:match[1]??match[2]??match[3]??''});
  offset=index+match[0].length;
  if(result.length>256)return [{kind:'text',text}];
 }
 if(offset<text.length)result.push({kind:'text',text:text.slice(offset)});
 return result;
}
