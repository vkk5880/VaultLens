import {inspectImage} from './attachment-policy';
const LIMIT=15*1024*1024;
function event(target:HTMLVideoElement,name:string,signal:AbortSignal){
 return new Promise<void>((resolve,reject)=>{
  const cleanup=()=>{target.removeEventListener(name,success);target.removeEventListener('error',fail);signal.removeEventListener('abort',fail);};
  const success=()=>{cleanup();resolve();};
  const fail=()=>{cleanup();reject(new Error(signal.aborted?'CANCELLED':'INVALID_INPUT'));};
  if(signal.aborted){fail();return;}
  target.addEventListener(name,success,{once:true});target.addEventListener('error',fail,{once:true});signal.addEventListener('abort',fail,{once:true});
 });
}
/** Browser-local video frames only, no audio extraction or network. */
export async function sampleLocalVideo(file:Blob,verified:()=>boolean,signal:AbortSignal){
 if(!verified()||signal.aborted)throw new Error('MODEL_UNAVAILABLE');
 if(file.type!=='video/mp4'||file.size<12||file.size>LIMIT)throw new Error('INVALID_INPUT');
 const signature=new Uint8Array(await file.slice(0,12).arrayBuffer());
 if(String.fromCharCode(...signature.subarray(4,8))!=='ftyp')throw new Error('INVALID_INPUT');
 const combined=AbortSignal.any([signal,AbortSignal.timeout(30000)]),video=document.createElement('video');
 video.muted=true;video.preload='metadata';video.playsInline=true;
 const url=URL.createObjectURL(file),canvas=document.createElement('canvas');
 const abort=()=>{video.pause();video.removeAttribute('src');video.load();URL.revokeObjectURL(url);canvas.width=0;canvas.height=0;};
 combined.addEventListener('abort',abort,{once:true});
 const check=()=>{if(combined.aborted||!verified())throw new Error('STALE_OPERATION');};
 try{
  const ready=event(video,'loadedmetadata',combined);video.src=url;await ready;check();
  const {duration,videoWidth:w,videoHeight:h}=video;
  if(!Number.isFinite(duration)||duration<=0||duration>60||!w||!h||w*h>20_000_000)throw new Error('QUOTA');
  const scale=Math.min(1,1024/Math.max(w,h));canvas.width=Math.max(1,Math.floor(w*scale));canvas.height=Math.max(1,Math.floor(h*scale));
  const drawing=canvas.getContext('2d');if(!drawing)throw new Error('MODEL_UNAVAILABLE');
  const count=Math.min(10,Math.max(1,Math.ceil(duration/6))),frames:{timestamp:number;bytes:Uint8Array}[]=[];
  let total=0;
  for(let i=0;i<count;i++){
   check();const timestamp=duration*(i+0.5)/count;
   const seek=event(video,'seeked',combined);video.currentTime=timestamp;await seek;check();
   drawing.drawImage(video,0,0,canvas.width,canvas.height);
   const blob=await new Promise<Blob>((resolve,reject)=>canvas.toBlob(v=>v?resolve(v):reject(new Error('INTERNAL')),'image/jpeg',0.75));
   check();const bytes=new Uint8Array(await blob.arrayBuffer());inspectImage(bytes,'image/jpeg');
   total+=bytes.length;if(total>8*1024*1024)throw new Error('QUOTA');frames.push({timestamp,bytes});
  }
  return {duration,frames,partial:true as const};
 }finally{combined.removeEventListener('abort',abort);abort();}
}
