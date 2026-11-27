import {SaxesParser} from 'saxes';
type Tag=Readonly<{name:string;local:string;attributes:Record<string,{value:string;local:string}>}>;
export interface XmlVisitor{open?(tag:Tag):void;text?(value:string):void;close?(tag:Tag):void}
export function attr(tag:Tag,name:string):string|undefined{return tag.attributes[name]?.value;}
/** Bounded XML events only. No DOM injection, DTDs, entities or external relationships. */
export function visitXml(bytes:Uint8Array,visitor:XmlVisitor,check:()=>void){
 if(bytes.length>32*1024*1024)throw new Error('QUOTA');
 const decoder=new TextDecoder('utf-8',{fatal:true}),parser=new SaxesParser({xmlns:true,defaultXMLVersion:'1.0',forceXMLVersion:true});
 let depth=0,nodes=0;
 parser.on('doctype',()=>{throw new Error('INVALID_INPUT');});
 parser.on('error',()=>{throw new Error('INVALID_INPUT');});
 parser.on('opentag',tag=>{
  check();if(++depth>64||++nodes>1_000_000||Object.keys(tag.attributes).length>64)throw new Error('QUOTA');
  for(const field of Object.values(tag.attributes))if(field.value.length>1024*1024)throw new Error('QUOTA');
  if(['oleObject','object','altChunk','control','externalLink','hyperlink'].includes(tag.local))throw new Error('INVALID_INPUT');
  if(tag.local==='Relationship'&&((attr(tag,'TargetMode')??'').toLowerCase()==='external'||
   /(?:^[A-Za-z][A-Za-z0-9+.-]*:|^\/\/|\\)/.test(attr(tag,'Target')??'')))throw new Error('INVALID_INPUT');
  visitor.open?.(tag);
 });
 parser.on('text',value=>{check();visitor.text?.(value);});
 parser.on('cdata',value=>{check();visitor.text?.(value);});
 parser.on('closetag',tag=>{visitor.close?.(tag);depth--;});
 for(let offset=0;offset<bytes.length;offset+=16384){check();parser.write(decoder.decode(bytes.subarray(offset,offset+16384),{stream:true}));}
 parser.write(decoder.decode()).close();
 if(depth!==0)throw new Error('INVALID_INPUT');
}
export function validateOfficeXml(files:ReadonlyMap<string,Uint8Array>,check:()=>void){
 for(const [name,bytes] of files){
  if(!/\.(?:xml|rels)$/i.test(name))continue;
  visitXml(bytes,{open:tag=>{
   if(tag.local==='Override'||tag.local==='Default'){
    const type=attr(tag,'ContentType')??'';
    if(/macroEnabled|vbaProject|activeX|oleObject/i.test(type))throw new Error('INVALID_INPUT');
   }
  }},check);
 }
}
