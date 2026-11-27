import type {OperationContext,OperationSnapshot} from '../contracts/runtime';
import type {Capability} from '../contracts/capabilities';
import {canUse} from '../contracts/capabilities';
import {runTypedWorker} from '../contracts/worker-codec';
import {embeddingCodec} from './embedding-codec';
import type {EmbeddingRequest} from './embedding-codec';

/** Optional capability remains off until local assets, CSP, cache-only execution and benchmark are proven. */
export async function embedLocal(ctx:OperationContext,current:()=>OperationSnapshot,capability:Capability|undefined,input:EmbeddingRequest){
 if(!canUse('embeddings',capability,true)||capability?.execution!=='local')throw new Error('MODEL_UNAVAILABLE');
 return runTypedWorker(()=>new Worker(new URL('../../workers/embeddings.worker.ts',import.meta.url),{type:'module'}),ctx,current,input,embeddingCodec);
}
