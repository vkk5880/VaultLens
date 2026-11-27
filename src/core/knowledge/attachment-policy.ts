export const IMAGE_LIMITS=Object.freeze({bytes:15*1024*1024,pixels:20_000_000});
export type ImageMime='image/jpeg'|'image/png';
export type ImageInfo=Readonly<{mime:ImageMime;width:number;height:number;orientation:number}>;
const invalid=():never=>{throw new Error('INVALID_INPUT');};
function dimensions(width:number,height:number){
 if(!width||!height||!Number.isSafeInteger(width*height))invalid();
 if(width*height>IMAGE_LIMITS.pixels)throw new Error('QUOTA');
}
function png(bytes:Uint8Array):ImageInfo{
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 if(bytes.length<45||![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))return invalid();
 let pos=8,width=0,height=0,idat=false,ended=false;
 while(pos+12<=bytes.length){
  const length=view.getUint32(pos),end=pos+12+length;
  if(end>bytes.length)return invalid();
  const name=String.fromCharCode(...bytes.subarray(pos+4,pos+8));
  if(pos===8){
   if(name!=='IHDR'||length!==13)return invalid();
   width=view.getUint32(pos+8);height=view.getUint32(pos+12);dimensions(width,height);
  }else if(name==='IHDR')return invalid();
  if(['acTL','fcTL','fdAT','eXIf'].includes(name))return invalid();
  if(name==='IDAT')idat=true;
  if(name==='IEND'){if(length!==0||!idat||end!==bytes.length)return invalid();ended=true;break;}
  pos=end;
 }
 if(!ended)return invalid();
 return {mime:'image/png',width,height,orientation:1};
}
function exif(segment:Uint8Array):number{
 if(segment.length<6||String.fromCharCode(...segment.subarray(0,6))!=='Exif\0\0')return 1;
 if(segment.length<14)return invalid();
 const view=new DataView(segment.buffer,segment.byteOffset+6,segment.length-6);
 const little=view.getUint16(0)===0x4949;
 if(!little&&view.getUint16(0)!==0x4d4d)return invalid();
 if(view.getUint16(2,little)!==42)return invalid();
 const offset=view.getUint32(4,little);
 if(offset<8||offset+2>view.byteLength)return invalid();
 const count=view.getUint16(offset,little);
 if(offset+2+count*12>view.byteLength)return invalid();
 for(let i=0;i<count;i++){
  const p=offset+2+i*12;
  if(view.getUint16(p,little)!==0x112)continue;
  if(view.getUint16(p+2,little)!==3||view.getUint32(p+4,little)!==1)return invalid();
  const orientation=view.getUint16(p+8,little);
  if(orientation<1||orientation>8)return invalid();
  return orientation;
 }
 return 1;
}
function jpeg(bytes:Uint8Array):ImageInfo{
 if(bytes.length<12||bytes[0]!==255||bytes[1]!==216||bytes[bytes.length-2]!==255||bytes[bytes.length-1]!==217)return invalid();
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 let pos=2,width=0,height=0,orientation=1,sawExif=false;
 while(pos<bytes.length-2){
  if(bytes[pos++]!==255)return invalid();
  while(bytes[pos]===255)pos++;
  const marker=bytes[pos++];
  if(marker===undefined||pos+2>bytes.length||marker===0||marker===217||marker===216)return invalid();
  const length=view.getUint16(pos),end=pos+length;
  if(length<2||end>bytes.length-2)return invalid();
  if(marker===0xe1){
   const segment=bytes.subarray(pos+2,end);
   if(segment.length>=6&&String.fromCharCode(...segment.subarray(0,6))==='Exif\0\0'){
    if(sawExif)return invalid();sawExif=true;orientation=exif(segment);
   }
  }
  if([0xc0,0xc1,0xc2].includes(marker)){
   if(width||length<8)return invalid();
   height=view.getUint16(pos+3);width=view.getUint16(pos+5);dimensions(width,height);
  }else if(marker>=0xc0&&marker<=0xcf&&![0xc4,0xcc].includes(marker))return invalid();
  if(marker===0xda){
   if(!width||!height||end>=bytes.length-2)return invalid();
   return {mime:'image/jpeg',width,height,orientation};
  }
  pos=end;
 }
 return invalid();
}
/** Header admission only: actual decode and normalized output revalidation are mandatory. */
export function inspectImage(bytes:Uint8Array,mime:ImageMime,filename?:string):ImageInfo{
 if(bytes.length>IMAGE_LIMITS.bytes)throw new Error('QUOTA');
 if(filename!==undefined&&!(mime==='image/jpeg'?/\.jpe?g$/i:/\.png$/i).test(filename))return invalid();
 if(mime==='image/jpeg')return jpeg(bytes);
 if(mime==='image/png')return png(bytes);
 return invalid();
}
export function imagePrompt(input:string):string{
 if(input.length>32768)throw new Error('QUOTA');
 return input.trim()||'Describe this image. For a receipt, extract the visible vendor, date and total, and identify uncertain fields.';
}
