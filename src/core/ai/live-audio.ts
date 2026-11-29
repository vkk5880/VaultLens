/** Local PCM conversion, playback, and bounded Web Audio microphone capture. */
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

export function describeMicrophoneError(error:unknown):string{
 if(error instanceof DOMException){
  if(error.name==='NotAllowedError'||error.name==='PermissionDeniedError')return 'Microphone access was denied. Allow microphone permission in your browser settings and try again.';
  if(error.name==='NotFoundError'||error.name==='DevicesNotFoundError')return 'No microphone was detected on this device.';
  if(error.name==='NotReadableError'||error.name==='TrackStartError')return 'The microphone is currently busy or unavailable.';
  if(error.name==='SecurityError')return 'Microphone access requires a secure HTTPS or localhost origin.';
 }
 if(error instanceof Error&&error.message==='UNSUPPORTED')return 'Web Audio microphone capture is not supported in this browser.';
 if(error instanceof Error&&error.message)return error.message;
 return 'Microphone capture failed.';
}

export class LivePlayback{
 #nodes=new Set<AudioBufferSourceNode>();#next=0;#closed=false;
 constructor(private readonly context:AudioContext,private readonly current:()=>boolean){}
 async ensureRunning(){
  if(this.#closed||!this.current())throw new Error('POLICY_DENIED');
  if(this.context.state==='suspended')await this.context.resume();
  if(this.context.state!=='running')throw new Error('POLICY_DENIED');
 }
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

const WORKLET_PROCESSOR_NAME='vaultlens-pcm16-capture';
const WORKLET_SOURCE=`
class VaultLensPcm16Capture extends AudioWorkletProcessor {
 process(inputs) {
  const input = inputs[0];
  if (input && input[0] && input[0].length > 0) {
   this.port.postMessage(new Float32Array(input[0]));
  }
  return true;
 }
}
registerProcessor('${WORKLET_PROCESSOR_NAME}', VaultLensPcm16Capture);
`;

export interface LiveMicrophoneOptions{
 onFrame:(pcmBytes:Uint8Array)=>void|Promise<void>;
 onError?:(message:string)=>void;
 signal?:AbortSignal;
}

/** Real Web Audio API microphone capture with guaranteed track and AudioContext teardown. */
export class LiveMicrophoneCapture{
 #stopped=false;
 private constructor(
  private readonly stream:MediaStream,
  private readonly context:AudioContext,
  private readonly cleanupGraph:()=>void,
 ){}

 static async start(options:LiveMicrophoneOptions):Promise<LiveMicrophoneCapture>{
  if(typeof navigator==='undefined'||!navigator.mediaDevices||typeof navigator.mediaDevices.getUserMedia!=='function'||typeof AudioContext==='undefined'){
   throw new Error('UNSUPPORTED');
  }
  if(options.signal?.aborted)throw new Error('CANCELLED');
  const stream=await navigator.mediaDevices.getUserMedia({audio:true});
  if(options.signal?.aborted){
   for(const track of stream.getTracks())track.stop();
   throw new Error('CANCELLED');
  }
  const context=new AudioContext();
  let sourceNode:MediaStreamAudioSourceNode|undefined;
  let workletNode:AudioWorkletNode|undefined;
  let scriptNode:ScriptProcessorNode|undefined;
  let muteGain:GainNode|undefined;
  let workletUrl:string|undefined;

  const stopTracks=()=>{for(const track of stream.getTracks()){try{track.stop();}catch{/* ignore */}}};
  const cleanupGraph=()=>{
   if(workletNode){workletNode.port.onmessage=null;try{workletNode.disconnect();}catch{/* ignore */}}
   if(scriptNode){scriptNode.onaudioprocess=null;try{scriptNode.disconnect();}catch{/* ignore */}}
   if(muteGain){try{muteGain.disconnect();}catch{/* ignore */}}
   if(sourceNode){try{sourceNode.disconnect();}catch{/* ignore */}}
   if(workletUrl){try{URL.revokeObjectURL(workletUrl);}catch{/* ignore */}}
  };

  try{
   if(context.state==='suspended')await context.resume();
   if(options.signal?.aborted)throw new Error('CANCELLED');
   sourceNode=context.createMediaStreamSource(stream);
   const sourceRate=context.sampleRate;
   const maxSliceSamples=Math.max(160,Math.floor(sourceRate/2));
   let queue:Promise<void>=Promise.resolve();
   const capture=new LiveMicrophoneCapture(stream,context,cleanupGraph);
   const dispatchSamples=(samples:Float32Array)=>{
    if(capture.stopped||options.signal?.aborted||!samples.length)return;
    for(let offset=0;offset<samples.length;offset+=maxSliceSamples){
     const slice=samples.subarray(offset,Math.min(samples.length,offset+maxSliceSamples));
     if(!slice.length)continue;
     let bytes:Uint8Array;
     try{bytes=pcm16le(slice,sourceRate,16000);}catch{return;}
     if(bytes.length<2||bytes.length>16000||bytes.length%2)continue;
     queue=queue.then(()=>options.onFrame(bytes)).catch(err=>{
      options.onError?.(describeMicrophoneError(err));
     });
    }
   };
   if(typeof AudioWorkletNode!=='undefined'&&context.audioWorklet&&typeof Blob!=='undefined'&&typeof URL.createObjectURL==='function'){
    workletUrl=URL.createObjectURL(new Blob([WORKLET_SOURCE],{type:'application/javascript'}));
    await context.audioWorklet.addModule(workletUrl);
    if(options.signal?.aborted)throw new Error('CANCELLED');
    workletNode=new AudioWorkletNode(context,WORKLET_PROCESSOR_NAME);
    workletNode.port.onmessage=event=>{
     if(event.data instanceof Float32Array)dispatchSamples(event.data);
    };
    sourceNode.connect(workletNode);
   }else if(typeof context.createScriptProcessor==='function'){
    scriptNode=context.createScriptProcessor(4096,1,1);
    muteGain=context.createGain();
    muteGain.gain.value=0;
    scriptNode.onaudioprocess=event=>{
     const channel=event.inputBuffer.getChannelData(0);
     if(channel.length)dispatchSamples(new Float32Array(channel));
    };
    sourceNode.connect(scriptNode);
    scriptNode.connect(muteGain);
    muteGain.connect(context.destination);
   }else{
    throw new Error('UNSUPPORTED');
   }
   options.signal?.addEventListener('abort',()=>{void capture.stop().catch(()=>{});},{once:true});
   return capture;
  }catch(error){
   cleanupGraph();
   stopTracks();
   if(context.state!=='closed'){try{await context.close();}catch{/* ignore */}}
   throw error;
  }
 }

 get stopped(){return this.#stopped;}

 async stop():Promise<void>{
  if(this.#stopped)return;
  this.#stopped=true;
  this.cleanupGraph();
  for(const track of this.stream.getTracks()){
   try{track.stop();}catch{/* ignore */}
  }
  if(this.context.state!=='closed'){
   try{await this.context.close();}catch{/* ignore */}
  }
 }
}
