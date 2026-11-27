import {z} from 'zod';
import {identity,record,revision,instant} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {normalRecord,threadSchema} from '../storage/schema';
import {readEpoch} from '../storage/transactions';
import {withWriter} from '../storage/writer-lock';
import {VaultCipher,openEnvelope,MAX_ENVELOPE_BYTES} from './envelope';
import type {EnvelopeIdentity} from './aad';
import type {VaultAccess,VaultSession} from './vault-session';

const payload=z.object({title:z.string().max(256),tags:z.array(z.string().max(64)).max(32),
  capturedAt:instant,mime:z.null(),hash:z.null(),fields:z.union([z.object({text:z.string().max(131072)}).strict(),threadSchema])}).strict();
export const vaultRecord=z.object({metadata:record,payload}).strict().superRefine((v,ctx)=>{
  const m=v.metadata;
  if(m.policy.storage!=='VAULT'||m.policy.egress!=='NEVER'||m.policy.sync!=='NEVER'||m.state!=='active'||
     m.lineage.length||m.origin!=='captured'||!['note','chat','secret'].includes(m.kind)||
     (m.kind==='chat'?!threadSchema.safeParse(v.payload.fields).success||!('turns' in v.payload.fields)||v.payload.fields.turns.some(t=>t.evidence.length>0)||v.payload.fields.text!==v.payload.fields.turns.map(t=>t.text).join('\n'):
       !z.object({text:z.string().max(131072)}).strict().safeParse(v.payload.fields).success))
    ctx.addIssue({code:'custom',message:'Unsupported protected record'});
});
export type VaultRecord=z.infer<typeof vaultRecord>;
export const vaultPackage=z.object({value:vaultRecord,history:z.array(z.union([normalRecord,vaultRecord])).max(256)}).strict().superRefine((v,ctx)=>{
  const m=v.value.metadata;
  if(v.history.some(h=>h.metadata.id!==m.id||h.metadata.profileId!==m.profileId||h.metadata.revision>=m.revision||
    h.metadata.kind!==m.kind||h.metadata.lineage.length||h.payload.mime!==null||h.payload.hash!==null)||
    new Set(v.history.map(h=>h.metadata.revision)).size!==v.history.length)
    ctx.addIssue({code:'custom',message:'Invalid protected history'});
});
export type VaultPackage=z.infer<typeof vaultPackage>;
export function recordPointer(access:VaultAccess,id:string,rev:number):EnvelopeIdentity{
  return {version:1,purpose:'record',namespace:access.namespace,tier:'VAULT',id:identity.parse(id),
    revision:revision.parse(rev),schemaVersion:1,keyId:access.keyId,manifestId:null,chunkIndex:null,chunkCount:null};
}
export async function sealPackage(cipher:VaultCipher,access:VaultAccess,value:VaultPackage):Promise<Uint8Array<ArrayBuffer>>{
  const checked=vaultPackage.parse(value),m=checked.value.metadata;
  if(m.profileId!==access.profileId)throw new Error('POLICY_DENIED');
  const plain=new TextEncoder().encode(JSON.stringify(checked));
  try{
    const sealed=await cipher.seal(access,access.key,recordPointer(access,m.id,m.revision),plain);
    return new TextEncoder().encode(JSON.stringify(sealed));
  }finally{plain.fill(0);}
}
export async function openPackage(access:VaultAccess,id:string,rev:number,bytes:Uint8Array):Promise<VaultPackage>{
  if(bytes.length>Math.ceil((MAX_ENVELOPE_BYTES+16)*4/3)+2048)throw new Error('INVALID_INPUT');
  const plain=await openEnvelope(access.key,recordPointer(access,id,rev),
    JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)),access.signal);
  try{
    const value=vaultPackage.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(plain)));
    if(value.value.metadata.profileId!==access.profileId||value.value.metadata.id!==id||value.value.metadata.revision!==rev)
      throw new Error('POLICY_DENIED');
    return value;
  }finally{plain.fill(0);}
}
/** Separate bounded ciphertext ledger; no reset on absent ledger with existing rows. Caller owns writer transaction. */
export async function reserveVaultBytes(db:KnowledgeDb,profileId:string,bytes:number){
  const key='profile:'+profileId+':vaultCipherBytes',row=await db.settings.get(key);
  if(!Number.isSafeInteger(bytes)||bytes===0)throw new Error('INVALID_INPUT');
  if(!row&&await db.vaultEnvelopes.where('profileId').equals(profileId).count())throw new Error('STORAGE_UNAVAILABLE');
  const used=row?.value??0;
  if(typeof used!=='number'||!Number.isSafeInteger(used)||used<0||used+bytes<0||used+bytes>128*1024*1024)throw new Error('QUOTA');
  await db.settings.put({key,value:used+bytes});
}
export class VaultRepository{
  readonly cipher:VaultCipher;
  constructor(private readonly db:KnowledgeDb,private readonly session:VaultSession,
    private readonly current:(ctx:OperationContext)=>boolean){
    this.cipher=new VaultCipher(session.keys);
  }
  private check(ctx:OperationContext,access:VaultAccess){
    if(!this.current(ctx)||!this.session.isCurrent(access)||ctx.profileId!==access.profileId||
      ctx.policyEpoch!==access.policyEpoch||ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('POLICY_DENIED');
  }
  async create(ctx:OperationContext,input:unknown,confirmed:boolean){
    if(!confirmed||ctx.purpose!=='capture')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    const value=vaultRecord.parse(structuredClone(input)),m=value.metadata;
    if(m.profileId!==ctx.profileId||m.revision!==1)throw new Error('INVALID_INPUT');
    const ciphertext=await sealPackage(this.cipher,access,{value,history:[]});
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.vaultEnvelopes,this.db.normalRecords,this.db.mutationJournal],async()=>{
      this.check(ctx,access);
      if(await readEpoch(this.db)!==ctx.policyEpoch||await this.db.normalRecords.get([ctx.profileId,m.id])||
        await this.db.vaultEnvelopes.get([ctx.profileId,m.id])||
        await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,m.id]).first())throw new Error('CONFLICT');
      await reserveVaultBytes(this.db,ctx.profileId,ciphertext.length);
      await this.db.vaultEnvelopes.add({profileId:ctx.profileId,id:m.id,revision:1,envelopeVersion:1,ciphertext});
      this.check(ctx,access);
    }));
    return m.id;
  }
  async read(ctx:OperationContext,id:string,intent:'manual'|'local-model',confirmed=false):Promise<VaultRecord>{
    identity.parse(id);
    if(intent!=='manual'||ctx.purpose!=='retrieve')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    const snapshot=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      this.check(ctx,access);
      if(await readEpoch(this.db)!==ctx.policyEpoch||
        await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first())
        throw new Error('POLICY_DENIED');
      const row=await this.db.vaultEnvelopes.get([ctx.profileId,id]);
      if(!row||row.envelopeVersion!==1)throw new Error('POLICY_DENIED');
      return row;
    }));
    const result=await openPackage(access,id,snapshot.revision,snapshot.ciphertext);
    await this.recheck(ctx,access,id,snapshot.revision);
    if(result.value.metadata.kind==='secret'&&(intent!=='manual'||!confirmed))throw new Error('POLICY_DENIED');
    return result.value;
  }
  private async recheck(ctx:OperationContext,access:VaultAccess,id:string,rev:number){
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      this.check(ctx,access);
      if(await readEpoch(this.db)!==ctx.policyEpoch||
        (await this.db.vaultEnvelopes.get([ctx.profileId,id]))?.revision!==rev||
        await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first())
        throw new Error('STALE_OPERATION');
      this.check(ctx,access);
    }));
    this.check(ctx,access);
  }
  async list(ctx:OperationContext){
    if(ctx.purpose!=='retrieve')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    const rows=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      const rows=await this.db.vaultEnvelopes.where('profileId').equals(ctx.profileId).limit(1001).toArray();
      if(rows.length>1000)throw new Error('QUOTA');
      const result=[];
      for(const row of rows){
        if(row.envelopeVersion!==1)throw new Error('INVALID_INPUT');
        if(!await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,row.id]).filter(j=>j.state!=='CLEANED').first())result.push(row);
      }
      this.check(ctx,access);return result;
    }));
    const result:{id:string;revision:number;kind:string;title:string}[]=[];
    let size=0;
    for(const row of rows){
      size+=row.ciphertext.length;if(size>16*1024*1024)throw new Error('QUOTA');
      const {value}=await openPackage(access,row.id,row.revision,row.ciphertext);
      await this.recheck(ctx,access,row.id,row.revision);
      result.push({id:row.id,revision:row.revision,kind:value.metadata.kind,
        title:value.metadata.kind==='secret'?'Protected secret':value.payload.title});
    }
    await this.session.assertCurrent(access);this.check(ctx,access);return result;
  }
  async replace(ctx:OperationContext,id:string,expected:number,input:unknown,confirmed:boolean){
    if(!confirmed||ctx.purpose!=='mutate')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    identity.parse(id);revision.parse(expected);
    const before=await this.db.vaultEnvelopes.get([ctx.profileId,id]);
    if(!before||before.envelopeVersion!==1||before.revision!==expected)throw new Error('CONFLICT');
    const old=await openPackage(access,id,expected,before.ciphertext);
    const value=vaultRecord.parse(structuredClone(input)),m=value.metadata,previous=old.value.metadata;
    if(m.id!==id||m.profileId!==ctx.profileId||m.revision!==revision.parse(expected+1)||
      m.kind!==previous.kind||m.createdAt!==previous.createdAt||JSON.stringify(m.policy)!==JSON.stringify(previous.policy))
      throw new Error('INVALID_INPUT');
    const ciphertext=await sealPackage(this.cipher,access,{value,history:[...old.history,old.value]});
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      await this.assertMutation(ctx,access,id,expected);
      const delta=ciphertext.length-before.ciphertext.length;
      if(delta)await reserveVaultBytes(this.db,ctx.profileId,delta);
      await this.db.vaultEnvelopes.put({...before,revision:m.revision,ciphertext});
      this.check(ctx,access);
    }));
    return m.revision;
  }
  async remove(ctx:OperationContext,id:string,expected:number,confirmed:boolean){
    if(!confirmed||ctx.purpose!=='mutate')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    identity.parse(id);revision.parse(expected);
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      const row=await this.assertMutation(ctx,access,id,expected);
      await reserveVaultBytes(this.db,ctx.profileId,-row.ciphertext.length);
      await this.db.vaultEnvelopes.delete([ctx.profileId,id]);
      await this.db.mutationJournal.add({profileId:ctx.profileId,id,operationId:ctx.operationId,
        revision:revision.parse(expected+1),kind:'delete',state:'CLEANED'});
      this.check(ctx,access);
    }));
  }
  private async assertMutation(ctx:OperationContext,access:VaultAccess,id:string,expected:number){
    this.check(ctx,access);
    const row=await this.db.vaultEnvelopes.get([ctx.profileId,id]);
    if(await readEpoch(this.db)!==ctx.policyEpoch||!row||row.revision!==expected||row.envelopeVersion!==1||
      await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first())
      throw new Error('CONFLICT');
    return row;
  }
}
