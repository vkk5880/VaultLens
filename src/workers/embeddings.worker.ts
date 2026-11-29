import {serveWorker} from '../core/contracts/worker-codec';
import {embeddingCodec,EMBEDDING_RUNTIME,EMBEDDING_MODEL,EMBEDDING_REVISION,MODEL_ROOT,MODEL_VERSION,vectorSchema} from '../core/knowledge/embedding-codec';
import {digestBytes} from '../core/storage/transactions';

const endpoint=globalThis as unknown as Parameters<typeof serveWorker>[0];
serveWorker(endpoint,embeddingCodec,async(input,context)=>{
 const check=()=>{if(context.signal.aborted||performance.now()>=context.deadline)throw new Error('CANCELLED');};
 check();
 if(typeof caches==='undefined')throw new Error('MODEL_UNAVAILABLE');
 const assets=new Map(input.assets.map(a=>[new URL(a.path,location.origin).href,a]));
 const cache=await caches.open('vaultlens-verified-model-assets-'+EMBEDDING_REVISION);
 // Fail fast before loading @huggingface/transformers if verified local weights are not cached.
 const readVerifiedAsset=async(href:string)=>{
  check();
  const asset=assets.get(href);
  if(!asset)throw new Error('POLICY_DENIED');
  const response=await cache.match(href);
  if(!response||!response.ok)throw new Error('MODEL_UNAVAILABLE');
  const bytes=new Uint8Array(await response.clone().arrayBuffer());
  if(bytes.byteLength!==asset.bytes||await digestBytes(bytes)!==asset.sha256)throw new Error('MODEL_INTEGRITY');
  check();
  return response;
 };
 for(const href of assets.keys())await readVerifiedAsset(href);
 // No model downloads or remote fallback in an inference worker. Only verified, preloaded static assets.
 globalThis.fetch=async(resource,init)=>{
  check();
  const request=new Request(resource,init);
  const url=new URL(request.url,location.origin);
  if(request.method!=='GET'||url.origin!==location.origin||!assets.has(url.href))throw new Error('POLICY_DENIED');
  return readVerifiedAsset(url.href);
 };
 const {env,pipeline}=await import('@huggingface/transformers');
 if(env.version!==EMBEDDING_RUNTIME)throw new Error('MODEL_UNAVAILABLE');
 env.allowRemoteModels=false;env.allowLocalModels=true;env.localModelPath=MODEL_ROOT;
 env.useBrowserCache=false;env.useFSCache=false;
 if(!env.backends.onnx?.wasm)throw new Error('MODEL_UNAVAILABLE');
 env.backends.onnx.wasm.wasmPaths=MODEL_ROOT+'runtime/';
 env.backends.onnx.wasm.numThreads=1;
 const extractor=await pipeline('feature-extraction',EMBEDDING_MODEL,{device:input.device,dtype:'q8',revision:EMBEDDING_REVISION,local_files_only:true});
 try{
  check();
  const output=await extractor(input.texts,{pooling:'mean',normalize:true});
  check();
  const vectors=output.tolist().map((value:unknown)=>vectorSchema.parse(value));
  if(vectors.length!==input.texts.length)throw new Error('INVALID_RESULT');
  return {modelVersion:MODEL_VERSION,vectors};
 }finally{await extractor.dispose();}
});
