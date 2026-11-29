import {attr,visitXml} from './office-xml';
const MAX_ROWS=100000,MAX_COLS=256,MAX_CELL=1024*1024,encoder=new TextEncoder();
const requireFile=(files:ReadonlyMap<string,Uint8Array>,name:string)=>{const v=files.get(name);if(!v)throw new Error('INVALID_INPUT');return v;};
export type SheetCell=Readonly<{row:number;column:number;value:string|null;kind:'string'|'number'|'boolean'|'formula-cache'|'formula-missing'|'error';style:string|null}>;
export type OfficeSheet=Readonly<{name:string;cells:readonly SheetCell[]}>;
function coordinate(value:string){
 const m=/^([A-Z]{1,3})([1-9][0-9]{0,5})$/.exec(value);
 if(!m)throw new Error('INVALID_INPUT');
 let col=0;for(const ch of m[1]!)col=col*26+ch.charCodeAt(0)-64;
 const row=Number(m[2]);if(row>MAX_ROWS||col>MAX_COLS)throw new Error('QUOTA');return {row,column:col};
}
export function inspectWorkbook(files:ReadonlyMap<string,Uint8Array>,check:()=>void){
 const rels=new Map<string,string>(),sheetRefs:{name:string;id:string}[]=[];
 visitXml(requireFile(files,'xl/_rels/workbook.xml.rels'),{open:tag=>{
  if(tag.local!=='Relationship')return;
  const id=attr(tag,'Id'),target=attr(tag,'Target');
  if(!id||!target||rels.has(id))throw new Error('INVALID_INPUT');
  if(/(?:^|\/)\.\.(?:\/|$)/.test(target))throw new Error('INVALID_INPUT');
  rels.set(id,target.startsWith('/')?target.slice(1):'xl/'+target.replace(/^\.\//,''));
 }},check);
 let dateSystem:'1900'|'1904'='1900';
 visitXml(requireFile(files,'xl/workbook.xml'),{open:tag=>{
  if(tag.local==='workbookPr'&&['1','true'].includes(attr(tag,'date1904')??''))dateSystem='1904';
  if(tag.local==='sheet'){
   const name=attr(tag,'name'),id=attr(tag,'r:id');
   if(!name||name.length>256||!id||sheetRefs.length>=1000||sheetRefs.some(s=>s.name===name||s.id===id))throw new Error('INVALID_INPUT');
   sheetRefs.push({name,id});
  }
 }},check);
 const shared:string[]=[];const sharedFile=files.get('xl/sharedStrings.xml');
 if(sharedFile){
  let item:string|null=null,inText=false,phonetic=false,bytes=0;
  visitXml(sharedFile,{open:tag=>{if(tag.local==='si')item='';if(tag.local==='rPh')phonetic=true;if(tag.local==='t'&&!phonetic)inText=true;},
   text:t=>{if(item!==null&&inText){item+=t;if(item.length>MAX_CELL)throw new Error('QUOTA');}},
   close:tag=>{if(tag.local==='t')inText=false;if(tag.local==='rPh')phonetic=false;if(tag.local==='si'&&item!==null){
    bytes+=encoder.encode(item).length;if(shared.length>=MAX_ROWS*2||bytes>32*1024*1024)throw new Error('QUOTA');shared.push(item);item=null;
   }}},check);
 }
 let totalCells=0,totalRows=0,totalBytes=0;
 const sheets:OfficeSheet[]=sheetRefs.map(ref=>{
  const path=rels.get(ref.id);if(!path||!/^xl\/worksheets\/sheet[0-9]+\.xml$/.test(path))throw new Error('INVALID_INPUT');
  const cells:SheetCell[]=[],rows=new Set<number>(),seen=new Set<string>();
  let cell:{row:number;column:number;t:string;style:string|null;formula:boolean;v:string;hasValue:boolean}|null=null,read=false;
  visitXml(requireFile(files,path),{open:tag=>{
   if(tag.local==='c'){
    if(cell)throw new Error('INVALID_INPUT');
    const pos=attr(tag,'r');if(!pos||seen.has(pos))throw new Error('INVALID_INPUT');seen.add(pos);
    const p=coordinate(pos);rows.add(p.row);cell={...p,t:attr(tag,'t')??'n',style:attr(tag,'s')??null,formula:false,v:'',hasValue:false};
    if(++totalCells>MAX_ROWS*MAX_COLS)throw new Error('QUOTA');
   }
   if(cell&&tag.local==='f')cell.formula=true;
   if(cell&&(tag.local==='v'||(cell.t==='inlineStr'&&tag.local==='t'))){read=true;cell.hasValue=true;}
  },text:t=>{if(cell&&read){cell.v+=t;if(cell.v.length>MAX_CELL)throw new Error('QUOTA');}},
   close:tag=>{
    if(tag.local==='v'||tag.local==='t')read=false;
    if(tag.local!=='c'||!cell)return;
    let value:string|null=cell.hasValue&&!(cell.v===''&&(cell.t==='n'||cell.t==='b'))?cell.v:null;
    let kind:SheetCell['kind']=cell.t==='b'?'boolean':cell.t==='n'?'number':cell.t==='e'?'error':'string';
    if(cell.t==='s'&&value!==null){if(!/^\d+$/.test(value)||shared[Number(value)]===undefined)throw new Error('INVALID_INPUT');value=shared[Number(value)]!;}
    if(cell.formula)kind=value===null?'formula-missing':'formula-cache';
    if(value!==null){const n=encoder.encode(value).length;totalBytes+=n+96;if(n>MAX_CELL||totalBytes>64*1024*1024)throw new Error('QUOTA');}
    else totalBytes+=96;
    if(totalBytes>64*1024*1024)throw new Error('QUOTA');
    cells.push({row:cell.row,column:cell.column,value,kind,style:cell.style});cell=null;
   }},check);
  totalRows+=rows.size;if(totalRows>MAX_ROWS)throw new Error('QUOTA');
  return {name:ref.name,cells};
 });
 if(!sheets.length)throw new Error('INVALID_INPUT');
 return {dateSystem,sheets};
}
