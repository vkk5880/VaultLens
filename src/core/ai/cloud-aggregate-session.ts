import {z} from 'zod';
import type {KnowledgeDb} from '../storage/db';
import {DatasetStore} from '../storage/dataset-store';
import {KnowledgeRepository} from '../knowledge/repository';
import {NormalBlobStore} from '../storage/blob-store';
import {AnalyticsClient} from '../knowledge/analytics-client';
import type {DatasetManifest} from '../knowledge/dataset';
import type {PrivacyRuntime} from '../policy/host-runtime';
import type {OperationContext} from '../contracts/runtime';
import type {GrantBinding,ReviewApproval} from '../policy/consent';
import type {Payload} from '../policy/payload';
import {freezePayload} from '../policy/payload';
import type {ReviewState} from '../policy/review-session';
import type {TransportAdapter} from '../policy/egress';
import {eligibleSourcesCurrent} from '../policy/eligible-retrieval';
import {authorizeResolved} from '../policy/engine';
import {DisclosureHistory} from '../policy/disclosure-history';
import {digestBytes} from '../storage/transactions';
import {withWriter} from '../storage/writer-lock';
import {publicQuestion} from './redaction';
import {publicColumn,publicAggregateTool,proposalSchema,translatePublicProposal,safePublicAggregate,publicValueSchema,PUBLIC_AGGREGATE} from '../tools/cloud-aggregate';
import type {PublicProposal} from '../tools/cloud-aggregate';
type Column=z.infer<typeof publicColumn>;
export interface AggregateRelease{
 current(model:string):boolean;
 minimumContributors:number;
 /** Independent public/nonpersonal verification of the exact source and public schema; cannot be inferred from user approval. */
 publicSource(manifest:DatasetManifest,columns:readonly Column[],contributor:string):Promise<boolean>;
}
export type AggregateSelection=Readonly<{id:string;revision:number;columns:readonly Column[];contributor:string;confirmed:boolean}>;
type Review=Extract<ReviewState,{status:'review'}>;
type Pending={ctx:OperationContext;binding:GrantBinding;manifest:DatasetManifest;selection:AggregateSelection;
 store:DatasetStore;client:AnalyticsClient;payload:Payload;reviewId:string;adapterId:string;phase:'proposal'|'local'|'result'|'finished'};
const proposalResult=z.object({proposal:proposalSchema}).strict();
const responseResult=z.object({text:z.string().max(32768),observed:z.literal('IN_CLOUD'),finish:z.literal('STOP'),
 blocked:z.literal(false),elapsedMs:z.number().nonnegative()}).strict();
const digest=(text:string)=>digestBytes(new TextEncoder().encode(text));
/** One public proposal and at most one separately consented result. No automatic handoff. */
export class CloudAggregateSession{
 #pending:Pending|undefined;
 #busy=false;
 constructor(private readonly db:KnowledgeDb,private readonly runtime:PrivacyRuntime,private readonly release:AggregateRelease,
  private readonly adapters:Map<string,TransportAdapter>,private readonly adapter:(payload:Payload)=>TransportAdapter){}
 private current(p:Pending){
  return this.#pending===p&&!p.ctx.signal.aborted&&this.release.current(p.payload.model)&&this.runtime.current(p.ctx,p.binding);
 }
 private async eligible(p:Pending){
  return this.current(p)&&await withWriter(p.ctx.profileId,p.ctx.signal,()=>this.db.transaction('r',
   [this.db.settings,this.db.normalRecords,this.db.mutationJournal],()=>eligibleSourcesCurrent(this.db,p.ctx,p.binding.sources)));
 }
 private review(p:Pending):Review{
  if(!this.current(p))throw new Error('STALE_OPERATION');
  const state=this.runtime.review.prepare(p.ctx,p.binding,p.payload,16384);
  if(state.status!=='review')throw new Error('POLICY_DENIED');
  p.reviewId=state.id;return state;
 }
 async prepare(base:Payload,selection:AggregateSelection,signal:AbortSignal):Promise<Review>{
  if(this.#pending||this.#busy||!selection.confirmed||!this.release.current(base.model)||!publicQuestion(base.query,[])||
   !Number.isSafeInteger(this.release.minimumContributors)||this.release.minimumContributors<5)throw new Error('POLICY_DENIED');
  this.#busy=true;let ctx:OperationContext|undefined;
  try{
   const chosen=structuredClone(selection);
   ctx=await this.runtime.operation('infer',120000,signal);
   const c=ctx,initial=this.runtime.binding(ctx,[]),active=()=>this.runtime.current(c,initial)&&this.release.current(base.model);
   const authority={current:(x:OperationContext)=>x===c&&active(),allows:(x:OperationContext,m:import('../contracts/domain').RecordMetadata,op:'read'|'write',effective:import('../contracts/domain').Policy)=>
    x===c&&active()&&op==='read'&&effective.egress==='APPROVED_CLOUD'&&authorizeResolved(x,{fence:initial.fence,scope:{
     strict:'ONLINE_ALLOWED',vaultUnlocked:false,chatLocalOnly:false,humanConfirmed:false,publicReviewed:true,
     capabilityVerified:true,ciphertextVerified:false,ciphertextOptIn:false}},m,effective,'local-read').allowed};
   const repo=new KnowledgeRepository(this.db,authority),store=new DatasetStore(this.db,repo);
   const data=await store.read(ctx,chosen.id,chosen.revision);
   if(ctx.signal.aborted||!data||!await this.release.publicSource(data.manifest,chosen.columns,chosen.contributor))throw new Error('POLICY_DENIED');
   if(ctx.signal.aborted||!active())throw new Error('CANCELLED');
   const manifest=data.manifest,binding=this.runtime.binding(ctx,[manifest.source]);
   const payload:Payload={...base,purpose:'tool-followup',tools:[publicAggregateTool(chosen.columns)],toolResults:[],
    system:'',history:[],snippets:[],attachments:[],urls:[],config:{...base.config,mode:'ONLY_IN_CLOUD',grounding:'none'}};
   const blobs=new NormalBlobStore(this.db,authority,'idb',64*1024*1024);
   const client=new AnalyticsClient(repo,blobs,()=>{if(!active())throw new Error('STALE_OPERATION');return c;},active,store);
   const p:Pending={ctx,binding,manifest,selection:chosen,store,client,payload,reviewId:'',adapterId:'group05:aggregate:'+base.model,phase:'proposal'};
   this.#pending=p;
   if(!await this.eligible(p)||!await new DisclosureHistory(this.db,()=>this.release.current(base.model)).available(ctx))throw new Error('POLICY_DENIED');
   this.adapters.set(p.adapterId,this.adapter(payload));
   return this.review(p);
  }catch(error){if(this.#pending)this.close();else if(ctx)this.runtime.finish(ctx);throw error;}
  finally{this.#busy=false;}
 }
 async verify(payload:Payload,binding:GrantBinding):Promise<Omit<ReviewApproval,'humanConfirmed'>|null>{
  const p=this.#pending;
  if(!p||!['proposal','result'].includes(p.phase)||!await this.eligible(p)||
   binding.sessionId!==p.binding.sessionId||JSON.stringify(binding.sources)!==JSON.stringify(p.binding.sources)||
   freezePayload(payload,16384).serialized!==freezePayload(p.payload,16384).serialized||
   !await this.release.publicSource(p.manifest,p.selection.columns,p.selection.contributor))return null;
  return {independentPublic:true,nonPersonal:true,nonConfidential:true,providerTermsVerified:true,adapterVerified:true,
   dualEligible:false,groundingVerified:false,mediaVerified:false};
 }
 async approve(id:string){
  const p=this.#pending;return !!p&&!this.#busy&&id===p.reviewId&&await this.eligible(p)&&await this.runtime.review.approve(id,true);
 }
 async proposal(id:string){
  const p=this.#pending;if(!p||p.phase!=='proposal'||this.#busy||p.reviewId!==id)throw new Error('POLICY_DENIED');
  this.#busy=true;
  try{
   if(!await this.eligible(p))throw new Error('POLICY_DENIED');
   const request=this.runtime.review.request(id);if(!request)throw new Error('POLICY_DENIED');
   let proposal:PublicProposal|undefined;
   const outcome=await this.runtime.broker.dispatch(request,p.adapterId,value=>{proposal=proposalResult.parse(value).proposal;});
   this.runtime.review.close();
   if(outcome.status!=='applied'||!proposal||!await this.eligible(p))throw new Error('MODEL_UNAVAILABLE');
   p.phase='local';
   const q=translatePublicProposal(p.manifest,p.selection.columns,proposal);
   const result=await p.client.query(p.ctx,p.manifest,q),data=await p.store.read(p.ctx,p.manifest.source.id,p.manifest.source.revision);
   if(!data||!await this.eligible(p)||!await this.release.publicSource(p.manifest,p.selection.columns,p.selection.contributor))throw new Error('POLICY_DENIED');
   const safe=publicValueSchema.parse(safePublicAggregate(data,q,result,p.selection.contributor,this.release.minimumContributors,true));
   p.payload={...p.payload,toolResults:[{name:PUBLIC_AGGREGATE,arguments:proposal,result:safe}]};
   p.phase='result';
   return {result:safe,review:this.review(p)};
  }catch(error){this.close();throw error;}finally{this.#busy=false;}
 }
 async sendResult(id:string){
  const p=this.#pending;if(!p||p.phase!=='result'||this.#busy||id!==p.reviewId)throw new Error('POLICY_DENIED');
  this.#busy=true;
  try{
   if(!await this.eligible(p))throw new Error('POLICY_DENIED');
   const request=this.runtime.review.request(id);if(!request)throw new Error('POLICY_DENIED');
   const query=await digest(JSON.stringify([p.manifest.source.id,p.manifest.source.revision,p.manifest.hash,p.payload.toolResults[0]?.arguments]));
   const payload=await digest(request.candidate.serialized);
   await new DisclosureHistory(this.db,()=>this.release.current(p.payload.model)).reserve(p.ctx,p.binding.sources,query,payload,true);
   if(!await this.eligible(p))throw new Error('POLICY_DENIED');
   let result: z.infer<typeof responseResult>|undefined;
   const outcome=await this.runtime.broker.dispatch(request,p.adapterId,value=>{result=responseResult.parse(value);});
   if(outcome.status!=='applied'||!result||!await this.eligible(p))throw new Error('MODEL_UNAVAILABLE');
   p.phase='finished';return result;
  }finally{this.close();this.#busy=false;}
 }
 close(){const p=this.#pending;this.#pending=undefined;if(!p)return;this.runtime.review.close();this.adapters.delete(p.adapterId);p.client.clear();this.runtime.finish(p.ctx);}
}
