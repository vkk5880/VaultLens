import {z} from 'zod';
import {defaultWireLimits} from '../contracts/worker-wire';
import type {WorkerCodec} from '../contracts/worker-codec';
const row=z.object({id:z.string().min(1).max(128),recordId:z.string().uuid(),revision:z.number().int().positive().safe(),body:z.string().max(65536)}).strict();
const request=z.object({rows:z.array(row).max(1000),query:z.string().max(512),limit:z.number().int().min(1).max(20)}).strict();
const result=z.object({results:z.array(z.object({id:z.string().max(128),score:z.number().finite()}).strict()).max(20)}).strict();
export type IndexRequest=z.infer<typeof request>;
export type IndexResult=z.infer<typeof result>;
export const indexCodec:WorkerCodec<IndexRequest,IndexResult>={
 request:(value):value is IndexRequest=>request.safeParse(value).success,
 result:(value):value is IndexResult=>result.safeParse(value).success,
 limits:defaultWireLimits,
};
