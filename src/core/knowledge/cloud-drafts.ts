import {z} from 'zod';
import type {OperationContext} from '../contracts/runtime';
import {identity} from '../contracts/domain';
import type {ChatDrafts} from './drafts';

export const cloudIntentSchema=z.object({version:z.literal(1),intent:z.literal('review-cloud'),
 mode:z.enum(['auto','prefer-device','sanitize-cloud','prefer-cloud','cloud-only']),
 tier:z.enum(['NORMAL','VAULT']),selectedTurns:z.array(identity).max(32),
}).strict().superRefine((value,ctx)=>{
 if(new Set(value.selectedTurns).size!==value.selectedTurns.length||
  (value.tier==='VAULT'&&value.mode!=='sanitize-cloud'))ctx.addIssue({code:'custom',message:'Invalid deferred intent'});
});
export type CloudDraft=z.infer<typeof cloudIntentSchema>;
/** Existing canonical Normal chat draft store; no serialized provider request, token or background replay. */
export class CloudDrafts{
 constructor(private readonly drafts:ChatDrafts){}
 async save(ctx:OperationContext,thread:string,revision:number,input:unknown){
  const value=cloudIntentSchema.parse(input);
  if(value.tier!=='NORMAL')throw new Error('POLICY_DENIED');
  await this.drafts.save(ctx,thread,revision,JSON.stringify(value),'cloud-review');
 }
 async load(ctx:OperationContext,thread:string,revision:number):Promise<CloudDraft|null>{
  const raw=await this.drafts.load(ctx,thread,revision,'cloud-review');if(!raw)return null;
  try{const result=cloudIntentSchema.safeParse(JSON.parse(raw));return result.success&&result.data.tier==='NORMAL'?result.data:null;}catch{return null;}
 }
 clear(ctx:OperationContext,thread:string,revision:number){return this.drafts.save(ctx,thread,revision,'','cloud-review');}
}
