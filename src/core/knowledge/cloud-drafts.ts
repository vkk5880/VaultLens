import {z} from 'zod';
import type {OperationContext} from '../contracts/runtime';
import type {ChatDrafts} from './drafts';

const schema=z.object({intent:z.literal('review-cloud'),mode:z.enum(['auto','prefer-device','sanitize-cloud','prefer-cloud','cloud-only']),
 text:z.string().min(1).max(16000)}).strict();
export type CloudDraft=z.infer<typeof schema>;
/** Normal drafts reuse the canonical chat draft store. No frozen payload, grant or replay queue. */
export class CloudDrafts{
 constructor(private readonly drafts:ChatDrafts){}
 async save(ctx:OperationContext,thread:string,revision:number,input:unknown){
  const value=schema.parse(input);await this.drafts.save(ctx,thread,revision,JSON.stringify(value));
 }
 async load(ctx:OperationContext,thread:string,revision:number):Promise<CloudDraft|null>{
  const raw=await this.drafts.load(ctx,thread,revision);if(!raw)return null;
  try{const result=schema.safeParse(JSON.parse(raw));return result.success?result.data:null;}catch{return null;}
 }
 clear(ctx:OperationContext,thread:string,revision:number){return this.drafts.save(ctx,thread,revision,'');}
}
