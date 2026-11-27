import {z} from 'zod';
import {identity} from '../contracts/domain';
import {defaultWireLimits} from '../contracts/worker-wire';
import type {WorkerCodec} from '../contracts/worker-codec';
const generation=identity;
const row=z.object({id:identity,revision:z.number().int().positive().safe(),title:z.string().max(256),body:z.string().max(131072),tags:z.array(z.string().max(64)).max(32)}).strict();
const request=z.discriminatedUnion('action',[
 z.object({action:z.literal('build'),generation,rows:z.array(row).max(1000)}).strict(),
 z.object({action:z.literal('search'),generation,query:z.string().max(512),limit:z.number().int().min(1).max(20),count:z.number().int().min(0).max(1000)}).strict(),
 z.object({action:z.literal('remove'),generation}).strict(),
]);
const result=z.discriminatedUnion('action',[
 z.object({action:z.literal('build'),count:z.number().int().min(0).max(1000)}).strict(),
 z.object({action:z.literal('search'),rows:z.array(z.object({id:identity,score:z.number().finite()}).strict()).max(20)}).strict(),
 z.object({action:z.literal('remove'),removed:z.literal(true)}).strict(),
]);
export type GenerationRequest=z.infer<typeof request>;
export type GenerationResult=z.infer<typeof result>;
export const generationCodec:WorkerCodec<GenerationRequest,GenerationResult>={
 request:(value):value is GenerationRequest=>request.safeParse(value).success,
 result:(value):value is GenerationResult=>result.safeParse(value).success,
 limits:defaultWireLimits,
};
