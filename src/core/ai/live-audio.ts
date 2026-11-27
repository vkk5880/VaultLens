/** Local PCM conversion; no audio recording or network dispatch. */
export function pcm16le(samples:Float32Array,sourceRate:number,targetRate=16000):Uint8Array{
 if(!Number.isFinite(sourceRate)||sourceRate<8000||sourceRate>192000||targetRate!==16000||samples.length>Math.ceil(sourceRate/2)||!samples.length)throw new Error('INVALID_INPUT');
 const count=Math.floor(samples.length*targetRate/sourceRate),bytes=new Uint8Array(count*2),view=new DataView(bytes.buffer);
 for(let i=0;i<count;i++){
  const start=i*sourceRate/targetRate,end=(i+1)*sourceRate/targetRate;let sum=0,weight=0;
  for(let j=Math.floor(start);j<Math.min(samples.length,Math.ceil(end));j++){
   const part=Math.min(end,j+1)-Math.max(start,j);if(part<=0)continue;
   const sample=samples[j]!;if(!Number.isFinite(sample))throw new Error('INVALID_INPUT');sum+=sample*part;weight+=part;
  }
  const value=Math.max(-1,Math.min(1,weight?sum/weight:0));view.setInt16(i*2,Math.round(value*(value<0?32768:32767)),true);
 }
 return bytes;
}
export class LivePlayback{
 #nodes=new Set<AudioBufferSourceNode>();#next=0;#closed=false;
 constructor(private readonly context:AudioContext,private readonly current:()=>boolean){}
 enqueue(base64:string){
  if(this.#closed||!this.current()||base64.length>64000||this.context.state!=='running')throw new Error('POLICY_DENIED');
  const raw=atob(base64);if(!raw.length||raw.length%2||raw.length>96000)throw new Error('INVALID_INPUT');
  const now=this.context.currentTime,start=Math.max(now,this.#next),duration=raw.length/48000;
  if(start+duration-now>2){this.flush();throw new Error('QUOTA');}
  const buffer=this.context.createBuffer(1,raw.length/2,24000),channel=buffer.getChannelData(0);
  for(let i=0;i<channel.length;i++){const n=raw.charCodeAt(i*2)|(raw.charCodeAt(i*2+1)<<8);channel[i]=(n>=32768?n-65536:n)/32768;}
  const node=this.context.createBufferSource();node.buffer=buffer;node.connect(this.context.destination);
  this.#nodes.add(node);node.onended=()=>{this.#nodes.delete(node);node.disconnect();};node.start(start);this.#next=start+duration;
 }
 flush(){for(const node of this.#nodes){node.onended=null;try{node.stop();}catch{/* ended */}node.disconnect();}this.#nodes.clear();this.#next=0;}
 async close(){if(this.#closed)return;this.#closed=true;this.flush();await this.context.close();}
}
