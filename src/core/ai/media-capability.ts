import {inspectImage} from '../knowledge/attachment-policy';
import type {Payload} from '../policy/payload';
import {freezePayload,readPayload} from '../policy/payload';
export type CloudMediaMime=Payload['attachments'][number]['mime'];
export type MediaInspection=Readonly<{mime:CloudMediaMime;digest:string;pages?:number;duration?:number;decodedPixels?:number}>;
export type CloudMediaSelection=Readonly<{files:readonly File[];publicConfirmed:boolean}>;
export interface CloudMediaCapability{
 current(model:string,mime:CloudMediaMime):boolean;
 /** Real local media inspection, bound to the exact bytes and public provenance. */
 inspect(bytes:Uint8Array,mime:CloudMediaMime,signal:AbortSignal):Promise<MediaInspection>;
}
export const MAX_INLINE=135000; // Existing broker has a stricter per-part 180000 base64 limit.
const encoder=new TextEncoder();
export async function prepareCloudMedia(base:Payload,files:readonly {bytes:Uint8Array;mime:CloudMediaMime}[],
 capability:CloudMediaCapability,signal:AbortSignal,publicConfirmed:boolean,maxBytes=262144){
 if(!publicConfirmed||signal.aborted||base.config.mode!=='ONLY_IN_CLOUD'||base.purpose!=='inference'||
  base.attachments.length||base.snippets.length>20||base.history.length>32||base.tools.length||base.toolResults.length||base.urls.length||
  base.config.grounding!=='none'||!files.length||files.length>8)throw new Error('POLICY_DENIED');
 const attachments:Payload['attachments']=[];let total=0;
 for(const file of files){
  if(signal.aborted||!capability.current(base.model,file.mime)||file.bytes.length<1||file.bytes.length>MAX_INLINE)throw new Error('MODEL_UNAVAILABLE');
  const bytes=new Uint8Array(file.bytes);total+=bytes.length;if(total>14_000_000)throw new Error('QUOTA');
  if(file.mime==='image/jpeg'||file.mime==='image/png')inspectImage(bytes,file.mime);
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  const proof=await capability.inspect(new Uint8Array(bytes),file.mime,signal);
  if(signal.aborted||!capability.current(base.model,file.mime)||proof.mime!==file.mime||proof.digest!==digest)throw new Error('POLICY_DENIED');
  if(file.mime==='application/pdf'&&(!Number.isSafeInteger(proof.pages)||proof.pages!<1||proof.pages!>100))throw new Error('INVALID_INPUT');
  if((file.mime==='audio/wav'||file.mime==='video/mp4')&&(!Number.isFinite(proof.duration)||proof.duration!<=0||proof.duration!>60))throw new Error('INVALID_INPUT');
  let binary='';for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
  attachments.push({filename:'public-media-'+(attachments.length+1),mime:file.mime,base64:btoa(binary),
   metadata:{description:'SHA-256 '+digest}});
 }
 const payload:Payload={...base,attachments};
 const candidate=freezePayload(payload,Math.min(maxBytes,262144));
 if(encoder.encode(candidate.serialized).length>=20_000_000)throw new Error('QUOTA');
 return readPayload(candidate);
}
