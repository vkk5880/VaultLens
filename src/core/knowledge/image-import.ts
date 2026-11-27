import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {KnowledgeRepository} from './repository';
import type {NormalBlobStore} from '../storage/blob-store';
import type {DevicePrompt} from '../ai/adapters/device';
import {attachmentSource} from './attachment-source';
import {inspectImage,imagePrompt} from './attachment-policy';
import type {ImageMime} from './attachment-policy';
import {packLocal,unpackLocal,runLocalProcessing} from './local-processing';

export async function prepareLocalImage(repo:KnowledgeRepository,blobs:NormalBlobStore,ctx:OperationContext,
 current:()=>OperationSnapshot,id:string,revision:number,mime:ImageMime,filename:string,prompt:string,verified:()=>boolean){
 if(!verified())throw new Error('MODEL_UNAVAILABLE');
 const original=await attachmentSource(repo,ctx,id,revision,mime);
 const authorized=async()=>verified()&&JSON.stringify(original)===JSON.stringify(await attachmentSource(repo,ctx,id,revision,mime));
 const result=await runLocalProcessing(ctx,current,authorized,
  ()=>new Worker(new URL('../../workers/image.worker.ts',import.meta.url),{type:'module'}),
  async()=>packLocal({mime,filename},await blobs.read(ctx,original.attachment)),30000);
 const normalized=unpackLocal(result),info=inspectImage(normalized.bytes,mime);
 if(info.orientation!==1||normalized.bytes.length>135000||Math.max(info.width,info.height)>2048||
  JSON.stringify(info)!==JSON.stringify(normalized.metadata))throw new Error('INVALID_INPUT');
 let binary='';
 for(let i=0;i<normalized.bytes.length;i+=8192)binary+=String.fromCharCode(...normalized.bytes.subarray(i,i+8192));
 const input:DevicePrompt={text:imagePrompt(prompt),image:{mimeType:mime,data:btoa(binary)}};
 return {input,source:original.source,info};
}
