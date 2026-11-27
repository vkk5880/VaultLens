import {readOfficeZip} from './office-zip';
import {validateOfficeXml,visitXml} from './office-xml';
import {inspectWorkbook} from './office-sheet';
import type {OfficeSheet} from './office-sheet';
import {prepareDataset} from './dataset';
import type {DatasetColumn} from './dataset';
import {minorUnits} from '../tools/decimal';
import type {CsvRow} from '../tools/csv-parser';
export function extractOffice(bytes:Uint8Array,format:'docx'|'xlsx',check:()=>void){
 const files=readOfficeZip(bytes,check);validateOfficeXml(files,check);
 if(format==='xlsx')return {kind:'xlsx' as const,...inspectWorkbook(files,check)};
 const document=files.get('word/document.xml');if(!document)throw new Error('INVALID_INPUT');
 let text='',read=false;
 const append=(s:string)=>{text+=s;if(text.length>131072)throw new Error('QUOTA');};
 visitXml(document,{open:tag=>{if(tag.local==='t')read=true;if(tag.local==='tab')append('\t');if(tag.local==='br')append('\n');},
  text:value=>{if(read)append(value);},close:tag=>{if(tag.local==='t')read=false;if(tag.local==='p')append('\n');}},check);
 return {kind:'docx' as const,text:text.normalize('NFC')};
}
/** Excel serials are interpreted only as explicitly chosen UTC dates/timestamps; reject fictitious 1900-02-29 and fractional millisecond loss. */
export function excelDate(value:string,system:'1900'|'1904',timestamp:boolean){
 const parts=/^(\d+)(?:\.(\d{1,15}))?$/.exec(value);if(!parts)throw new Error('INVALID_INPUT');
 const whole=Number(parts[1]),fraction=parts[2]??'';
 if(!Number.isSafeInteger(whole)||whole>2958465||(system==='1900'&&(whole===0||whole===60)))throw new Error('INVALID_INPUT');
 const denominator=10n**BigInt(fraction.length),numerator=minorUnits('0'+(fraction?'.'+fraction:''),fraction.length)*86400000n;
 if(numerator%denominator!==0n||(!timestamp&&numerator!==0n))throw new Error('INVALID_INPUT');
 const epoch=system==='1904'?Date.UTC(1904,0,1):Date.UTC(1899,11,31);
 const adjusted=system==='1900'&&whole>60?whole-1:whole;
 const date=new Date(epoch+adjusted*86400000+Number(numerator/denominator)).toISOString();
 if(!/^\d{4}-/.test(date))throw new Error('INVALID_INPUT');return timestamp?date:date.slice(0,10);
}
/** Explicit selection of physical worksheet and confirmed cached-formula/date policy. No formula execution. */
export function normalizeWorksheet(sheet:OfficeSheet,options:Readonly<{source:unknown;hash:string;timezone:string;
 columns:readonly Omit<DatasetColumn,'id'|'label'>[];acceptFormulaCache:boolean;dateSystemConfirmed:boolean;dateSystem:'1900'|'1904';confirmPartial:boolean}>){
 if(!options.dateSystemConfirmed||!sheet.cells.length)throw new Error('POLICY_DENIED');
 const byRow=new Map<number,Map<number,string|null>>();let width=0;
 for(const cell of sheet.cells){
  if(cell.kind==='formula-missing'||cell.kind==='error'||(cell.kind==='formula-cache'&&!options.acceptFormulaCache))throw new Error('INVALID_INPUT');
  const type=options.columns[cell.column-1]?.type;
  const dateValue=cell.row>1&&cell.value!==null&&['date','timestamp'].includes(type??'')&&(cell.kind==='number'||cell.kind==='formula-cache')?excelDate(cell.value,options.dateSystem,type==='timestamp'):cell.value;
  const row=byRow.get(cell.row)??new Map<number,string|null>();
  if(row.has(cell.column))throw new Error('INVALID_INPUT');
  row.set(cell.column,cell.kind==='boolean'&&cell.value!==null?(cell.value==='1'?'true':cell.value==='0'?'false':cell.value):dateValue);
  byRow.set(cell.row,row);width=Math.max(width,cell.column);
 }
 if(width!==options.columns.length||!byRow.has(1))throw new Error('INVALID_INPUT');
 const values=(row:Map<number,string|null>)=>Array.from({length:width},(_,i)=>row.get(i+1)??null);
 const last=Array.from(byRow.keys()).reduce((a,b)=>Math.max(a,b),1),rows:CsvRow[]=[],rejected:number[]=[];
 for(let row=2;row<=last;row++){const cells=byRow.get(row);if(cells)rows.push({row,cells:values(cells)});else rejected.push(row);}
 const data=prepareDataset({header:values(byRow.get(1)!).map(v=>v??''),rows,rejected,delimiter:',',encoding:'utf-8'},options);
 return {...data,manifest:{...data.manifest,worksheet:{name:sheet.name,dateSystem:options.dateSystem,cachedFormulas:options.acceptFormulaCache}}};
}
