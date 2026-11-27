import {z} from 'zod';
import {defaultWireLimits} from '../contracts/worker-wire';
import type {WorkerCodec} from '../contracts/worker-codec';
export const EMBEDDING_RUNTIME='3.8.1';
export const EMBEDDING_MODEL='Xenova/all-MiniLM-L6-v2';
export const EMBEDDING_REVISION='da5f6eac91a9596269707e15ec694e50e25a0d14';
export const MODEL_ROOT='/models/vaultlens-embeddings/'+EMBEDDING_REVISION+'/';
export const MODEL_VERSION=EMBEDDING_RUNTIME+':'+EMBEDDING_REVISION;
const asset=z.object({path:z.string().min(1).max(256).regex(/^\/models\/vaultlens-embeddings\/[a-zA-Z0-9_./-]+$/)
 .refine(p=>p.startsWith(MODEL_ROOT)&&!p.split('/').includes('..')),sha256:z.string().regex(/^[a-f0-9]{64}$/),bytes:z.number().int().min(1).max(64*1024*1024)}).strict();
const request=z.object({device:z.enum(['wasm','webgpu']),texts:z.array(z.string().min(1).max(4096)).min(1).max(16),
 assets:z.array(asset).min(1).max(32)}).strict().refine(v=>v.assets.reduce((n,a)=>n+a.bytes,0)<=128*1024*1024&&new Set(v.assets.map(a=>a.path)).size===v.assets.length);
export const vectorSchema=z.array(z.number().finite().min(-1).max(1)).length(384)
 .refine(v=>Math.abs(v.reduce((sum,x)=>sum+x*x,0)-1)<0.01);
const result=z.object({modelVersion:z.literal(MODEL_VERSION),vectors:z.array(vectorSchema).min(1).max(16)}).strict();
export type EmbeddingRequest=z.infer<typeof request>;
export type EmbeddingResult=z.infer<typeof result>;
export const embeddingCodec:WorkerCodec<EmbeddingRequest,EmbeddingResult>={
 request:(v):v is EmbeddingRequest=>request.safeParse(v).success,
 result:(v):v is EmbeddingResult=>result.safeParse(v).success,limits:defaultWireLimits,
};
