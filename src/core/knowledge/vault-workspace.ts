import {identity,revision} from '../contracts/domain';
import {createOperation} from '../contracts/runtime';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {readEpoch} from '../storage/transactions';
import {withWriter} from '../storage/writer-lock';
import {VaultSession} from '../crypto/vault-session';
import {VaultLockCoordinator} from '../crypto/lock-coordinator';
import {VaultRepository} from '../crypto/vault-repository';
import {threadSchema} from '../storage/schema';
import type {VaultRecord} from '../crypto/vault-repository';

export type VaultView=Readonly<{configured:boolean;unlocked:boolean;generation:number}>;
/** Local-only UI facade. The key and raw storage are never exposed to React. */
export class VaultWorkspace{
 #session:VaultSession;
 #lock:VaultLockCoordinator;
 #repo:VaultRepository;
 #active=new Set<OperationContext>();
 #listeners=new Set<()=>void>();
 #view:VaultView;
 #closed=false;
 private constructor(private readonly db:KnowledgeDb,profileId:string,namespace:string,configured:boolean){
  this.#view=Object.freeze({configured,unlocked:false,generation:0});
  this.#session=new VaultSession(db,profileId,namespace,()=>this.publish());
  this.#lock=new VaultLockCoordinator(db,this.#session,{clear:()=>this.#active.clear()});
  this.#repo=new VaultRepository(db,this.#session,ctx=>!this.#closed&&this.#active.has(ctx));
 }
 static async open(db:KnowledgeDb,profileId:string,signal:AbortSignal){
  const namespace=await withWriter(profileId,signal,()=>db.transaction('rw',[db.settings,db.vaultEnvelopes,db.keyEnvelopes],async()=>{
   const key='profile:'+identity.parse(profileId)+':vaultNamespace',row=await db.settings.get(key);
   if(row){
    const namespace=identity.parse(row.value);
    if(!await db.keyEnvelopes.get([profileId,namespace])&&await db.vaultEnvelopes.where('profileId').equals(profileId).count())throw new Error('STORAGE_UNAVAILABLE');
    return namespace;
   }
   if(await db.vaultEnvelopes.where('profileId').equals(profileId).count())throw new Error('STORAGE_UNAVAILABLE');
   const value=crypto.randomUUID();await db.settings.add({key,value});return value;
  }));
  if(signal.aborted)throw new Error('CANCELLED');
  const configured=!!await db.keyEnvelopes.get([profileId,namespace]);
  if(signal.aborted)throw new Error('CANCELLED');
  return new VaultWorkspace(db,profileId,namespace,configured);
 }
 private publish(){
  if(!this.#session.unlocked)this.#active.clear();
  this.#view=Object.freeze({...this.#view,unlocked:!this.#closed&&this.#session.unlocked,generation:this.#view.generation+1});
  for(const fn of this.#listeners)fn();
 }
 subscribe=(fn:()=>void)=>{this.#listeners.add(fn);return ()=>{this.#listeners.delete(fn);};};
 snapshot=()=>this.#view;
 async unlock(password:string,setup:boolean){
  if(this.#closed)throw new Error('CANCELLED');
  try{await this.#session.unlock(password,setup);}
  finally{
   if(!this.#closed){
    const configured=!!await this.db.keyEnvelopes.get([this.#session.profileId,this.#session.namespace]);
    this.#view=Object.freeze({...this.#view,configured});this.publish();
   }
  }
 }
 lock(){return this.#lock.lock();}
 async changePassword(oldPassword:string,next:string){
  const access=await this.#session.access();
  try{await this.#session.keys.changePassword(access.profileId,access.namespace,oldPassword,next,access.policyEpoch,access.signal);}
  finally{await this.#lock.lock();}
 }
 private async run<T>(purpose:'capture'|'retrieve'|'mutate',work:(ctx:OperationContext)=>Promise<T>){
  if(this.#closed)throw new Error('CANCELLED');
  const access=await this.#session.access();
  const ctx=createOperation({operationId:crypto.randomUUID(),profileId:access.profileId,policyEpoch:access.policyEpoch,
   configVersion:1,capabilityVersion:1,purpose},90000,access.signal);
  this.#active.add(ctx);
  try{
   const result=await work(ctx);
   if(!this.#active.has(ctx)||await readEpoch(this.db)!==ctx.policyEpoch||!this.#session.isCurrent(access))throw new Error('STALE_OPERATION');
   return result;
  }finally{this.#active.delete(ctx);}
 }
 list(){return this.run('retrieve',ctx=>this.#repo.list(ctx));}
 reveal(id:string,confirmed:boolean){return this.run('retrieve',ctx=>this.#repo.read(ctx,id,'manual',confirmed));}
 capture(kind:'note'|'chat'|'secret',title:string,text:string){
  return this.run('capture',ctx=>{
   const now=new Date().toISOString(),id=crypto.randomUUID();
   const fields=kind==='chat'?{text,turns:text?[{id:crypto.randomUUID(),parentId:null,branchId:crypto.randomUUID(),
    role:'user',text,status:'complete',evidence:[]}]:[]}:{text};
   return this.#repo.create(ctx,{metadata:{schemaVersion:1,id,profileId:ctx.profileId,revision:1,kind,
    policy:{storage:'VAULT',egress:'NEVER',sync:'NEVER',version:1},createdAt:now,updatedAt:now,state:'active',lineage:[],origin:'captured'},
    payload:{title,tags:[],capturedAt:now,mime:null,hash:null,fields}},true);
  });
 }
 replace(value:VaultRecord,title:string,text:string){
  if(!['note','secret'].includes(value.metadata.kind))throw new Error('POLICY_DENIED');
  return this.run('mutate',ctx=>this.#repo.replace(ctx,value.metadata.id,value.metadata.revision,
   {...value,metadata:{...value.metadata,revision:revision.parse(value.metadata.revision+1),updatedAt:new Date().toISOString()},
    payload:{...value.payload,title,fields:{text}}},true));
 }
 appendChat(value:VaultRecord,text:string){
  if(value.metadata.kind!=='chat'||!text.trim())throw new Error('INVALID_INPUT');
  const previous=threadSchema.parse(value.payload.fields).turns, parent=previous.at(-1);
  const turns=[...previous,{id:crypto.randomUUID(),parentId:parent?.id??null,branchId:parent?.branchId??crypto.randomUUID(),
   role:'user',text,status:'complete',evidence:[]}];
  return this.run('mutate',ctx=>this.#repo.replace(ctx,value.metadata.id,value.metadata.revision,
   {...value,metadata:{...value.metadata,revision:revision.parse(value.metadata.revision+1),updatedAt:new Date().toISOString()},
    payload:{...value.payload,fields:{text:turns.map(t=>t.text).join('\n'),turns}}},true));
 }
 async captureDocument(file:File){
  if(file.size<1||file.size>15*1024*1024)throw new Error('QUOTA');
  return this.run('capture',async ctx=>{
   const bytes=new Uint8Array(await file.arrayBuffer());
   try{return await this.#repo.createDocument(ctx,file.name,file.type||'application/octet-stream',bytes,true);}
   finally{bytes.fill(0);}
  });
 }
 remove(id:string,rev:number,confirmed:boolean){return this.run('mutate',ctx=>this.#repo.remove(ctx,id,rev,confirmed));}
 close(){if(this.#closed)return;this.#closed=true;this.#lock.close();this.#active.clear();this.#listeners.clear();}
}
