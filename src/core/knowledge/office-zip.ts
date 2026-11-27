import {Inflate} from 'fflate';
const LIMIT=100*1024*1024;
const utf8=new TextDecoder('utf-8',{fatal:true});
const bad=():never=>{throw new Error('INVALID_INPUT');};
const crcTable=Uint32Array.from({length:256},(_,i)=>{
 let n=i;for(let j=0;j<8;j++)n=(n&1)?0xedb88320^(n>>>1):n>>>1;return n>>>0;
});
function crc32(bytes:Uint8Array){let c=0xffffffff;for(const b of bytes)c=crcTable[(c^b)&255]!^(c>>>8);return (c^0xffffffff)>>>0;}
function nameOf(bytes:Uint8Array){
 const name=utf8.decode(bytes);
 if(!name||name.length>512||name.startsWith('/')||name.includes('\\')||name.includes(':')||/[\x00-\x1f]/.test(name)||
 name.split('/').some((part,i,all)=>part==='.'||part==='..'||(!part&&i!==all.length-1))||
 /%(?:2e|2f|5c)/i.test(name)||name!==name.normalize('NFC')||
 /(?:^|\/)(?:vbaProject\.bin|activeX|embeddings|externalLinks)(?:\/|$)/i.test(name)||
 /\.(?:zip|docx|xlsx|docm|xlsm|exe|bin|ole|jar|7z|rar)$/i.test(name))return bad();
 return name;
}
/** Conservative OOXML ZIP admission: no ZIP64, descriptors, encrypted entries, aliases or symlinks. */
export function readOfficeZip(bytes:Uint8Array,check:()=>void):Map<string,Uint8Array>{
 if(bytes.length<22||bytes.length>15*1024*1024)return bad();
 const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const u16=(n:number)=>v.getUint16(n,true),u32=(n:number)=>v.getUint32(n,true);
 let end=-1;
 for(let i=bytes.length-22;i>=Math.max(0,bytes.length-65557);i--)if(u32(i)===0x06054b50&&i+22+u16(i+20)===bytes.length){end=i;break;}
 if(end<0||u16(end+4)||u16(end+6)||u16(end+8)!==u16(end+10))return bad();
 const count=u16(end+10),size=u32(end+12),offset=u32(end+16);
 if(!count||count>1000||offset+size!==end)return bad();
 let cursor=offset,declared=0,actual=0,compressedTotal=0;
 const names=new Set<string>(),ranges:{start:number;end:number}[]=[],result=new Map<string,Uint8Array>();
 for(let i=0;i<count;i++){
  check();if(cursor+46>end||u32(cursor)!==0x02014b50)return bad();
  const flags=u16(cursor+8),method=u16(cursor+10),checksum=u32(cursor+16),compressed=u32(cursor+20),length=u32(cursor+24);
  const n=u16(cursor+28),extra=u16(cursor+30),comment=u16(cursor+32),disk=u16(cursor+34),attrs=u32(cursor+38),local=u32(cursor+42);
  if(cursor+46+n+extra+comment>end||disk||(flags&~0x0806)!==0||![0,8].includes(method)||
   ((attrs>>>16)&0xf000)===0xa000||length>Math.max(1,compressed)*100||local+30>offset)return bad();
  const name=nameOf(bytes.subarray(cursor+46,cursor+46+n)),key=name.toLowerCase();
  if(names.has(key))return bad();names.add(key);
  if(u32(local)!==0x04034b50||u16(local+6)!==flags||u16(local+8)!==method||u32(local+14)!==checksum||
   u32(local+18)!==compressed||u32(local+22)!==length||u16(local+26)!==n)return bad();
  const start=local+30+n+u16(local+28),stop=start+compressed;
  if(stop>offset||nameOf(bytes.subarray(local+30,local+30+n))!==name||ranges.some(r=>local<r.end&&stop>r.start))return bad();
  ranges.push({start:local,end:stop});declared+=length;compressedTotal+=compressed;
  if(declared>LIMIT||declared>Math.max(1,compressedTotal)*100)throw new Error('QUOTA');
  const output=new Uint8Array(length);let used=0;
  const write=(chunk:Uint8Array)=>{
   check();if(used+chunk.length>length||actual+chunk.length>LIMIT)throw new Error('QUOTA');
   output.set(chunk,used);used+=chunk.length;actual+=chunk.length;
  };
  if(method===0){if(compressed!==length)return bad();write(bytes.subarray(start,stop));}
  else{
   if(!compressed)return bad();
   const inflater=new Inflate(write);
   for(let j=start;j<stop;j+=1024){check();const next=Math.min(j+1024,stop);inflater.push(bytes.subarray(j,next),next===stop);}
  }
  if(used!==length||crc32(output)!==checksum)return bad();
  if(name.endsWith('/')){if(length)return bad();}
  else{
   if(output[0]===0x50&&output[1]===0x4b&&[3,5,7].includes(output[2]??0))return bad();
   result.set(name,output);
  }
  cursor+=46+n+extra+comment;
 }
 if(cursor!==end||actual!==declared||!result.has('[Content_Types].xml'))return bad();
 return result;
}
