import {readOfficeZip} from './office-zip';
import {validateOfficeXml,visitXml} from './office-xml';
import {inspectWorkbook} from './office-sheet';
import type {OfficeSheet} from './office-sheet';
import {prepareDataset} from './dataset';
import type {DatasetColumn} from './dataset';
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
/** Explicit selection of physical worksheet and confirmed cached-formula/date policy. No formula execution. */
export function normalizeWorksheet(sheet:OfficeSheet,options:Readonly<{source:unknown;hash:string;timezone:string;
 columns:readonly Omit<DatasetColumn,'id'|'label'>[];acceptFormulaCache:boolean;dateSystemConfirmed:boolean;confirmPartial:boolean}>){
 if(!options.dateSystemConfirmed||!sheet.cells.length)throw new Error('POLICY_DENIED');
 const byRow=new Map<number,Map<number,string|null>>();let width=0;
 for(const cell of sheet.cells){
  if(cell.kind==='formula-missing'||cell.kind==='error'||(cell.kind==='formula-cache'&&!options.acceptFormulaCache))throw new Error('INVALID_INPUT');
  if(cell.style&&['date','timestamp'].includes(options.columns[cell.column-1]?.type??'')&&cell.kind!=='string')throw new Error('INVALID_INPUT');
  const row=byRow.get(cell.row)??new Map<number,string|null>();
  if(row.has(cell.column))throw new Error('INVALID_INPUT');
  row.set(cell.column,cell.kind==='boolean'&&cell.value!==null?(cell.value==='1'?'true':cell.value==='0'?'false':cell.value):cell.value);
  byRow.set(cell.row,row);width=Math.max(width,cell.column);
 }
 if(width!==options.columns.length||!byRow.has(1))throw new Error('INVALID_INPUT');
 const values=(row:Map<number,string|null>)=>Array.from({length:width},(_,i)=>row.get(i+1)??null);
 const rows:CsvRow[]=Array.from(byRow).filter(([n])=>n!==1).sort(([a],[b])=>a-b).map(([row,cells])=>({row,cells:values(cells)}));
 return prepareDataset({header:values(byRow.get(1)!).map(v=>v??''),rows,rejected:[],delimiter:',',encoding:'utf-8'},options);
}
