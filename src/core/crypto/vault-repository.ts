import {z} from 'zod';
import {identity,record,revision,instant} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {cloudIntentSchema} from '../knowledge/cloud-drafts';
import type {CloudDraft} from '../knowledge/cloud-drafts';
import {normalRecord,documentFields,threadSchema} from '../storage/schema';
import {readEpoch,bumpEpoch} from '../storage/transactions';
import {withWriter,notifyPolicyEpoch} from '../storage/writer-lock';
import {VaultCipher,openEnvelope,MAX_ENVELOPE_BYTES} from './envelope';
import type {EnvelopeIdentity} from './aad';
import type {VaultAccess,VaultSession} from './vault-session';
import {vaultAttachment,prepareVaultBlob,commitVaultBlob,readVaultBlob} from './vault-blob-store';
import {stageOutbox} from '../sync/outbox';
import type {PreparedSync} from '../sync/sync-crypto';
import {vaultLineage,assertNoVaultDependents} from './vault-lineage';
import {portableDeletionTier,listPortableTombstones} from '../storage/backup-tombstones';
import {fenceSyncOutbox} from '../sync/cleanup-intent';

const payload=z.object({title:z.string().max(256),tags:z.array(z.string().max(64)).max(32),
  capturedAt:instant,mime:z.string().max(128).nullable(),hash:z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  fields:z.object({text:z.string().max(131072)}).passthrough()}).strict();
export const vaultRecord=z.object({metadata:record,payload}).strict().superRefine((v,ctx)=>{
  const m=v.metadata;
  const shape=m.kind==='secret'
    ? m.lineage.length===0&&m.origin==='captured'&&v.payload.mime===null&&v.payload.hash===null&&
      z.object({text:z.string().max(131072)}).strict().safeParse(v.payload.fields).success
    : normalRecord.safeParse({...v,metadata:{...m,policy:{...m.policy,storage:'NORMAL',egress:'NEVER',sync:'NEVER'}}}).success;
  if(m.policy.storage!=='VAULT'||m.policy.egress==='APPROVED_CLOUD'||m.state!=='active'||!shape)
    ctx.addIssue({code:'custom',message:'Unsupported protected record'});
});
export type VaultRecord=z.infer<typeof vaultRecord>;
export const vaultPackage=z.object({value:vaultRecord,history:z.array(z.union([normalRecord,vaultRecord])).max(256),
  attachments:z.array(vaultAttachment).max(10).optional(),deferredCloudIntent:cloudIntentSchema.optional()}).strict().superRefine((v,ctx)=>{
  const m=v.value.metadata,attachments=v.attachments??[];
  if(v.deferredCloudIntent){
    const thread=threadSchema.safeParse(v.value.payload.fields);
    if(m.kind!=='chat'||v.deferredCloudIntent.tier!=='VAULT'||!thread.success||
      v.deferredCloudIntent.selectedTurns.some(id=>!thread.data.turns.some(turn=>turn.id===id)))ctx.addIssue({code:'custom',message:'Invalid encrypted deferred intent'});
  }
  if(v.history.some(h=>h.metadata.id!==m.id||h.metadata.profileId!==m.profileId||h.metadata.revision>=m.revision||
    h.metadata.kind!==m.kind)||new Set(v.history.map(h=>h.metadata.revision)).size!==v.history.length||
    new Set(attachments.map(a=>a.id)).size!==attachments.length||new Set(attachments.map(a=>a.sourceId)).size!==attachments.length||
    attachments.some(a=>a.revision>m.revision))
    ctx.addIssue({code:'custom',message:'Invalid protected history'});
  if(m.kind==='document'){
    const values=[v.value,...v.history];
    if(values.some(value=>{const d=documentFields.safeParse(value.payload.fields);return !d.success||d.data.attachmentIds.some(id=>!attachments.some(a=>a.sourceId===id));}))
      ctx.addIssue({code:'custom',message:'Missing protected attachment'});
  }else if(m.kind==='dataset'){
    if([v.value,...v.history].some(value=>!attachments.some(a=>a.sourceId===(value.payload.fields as {attachmentId?:unknown}).attachmentId)))
      ctx.addIssue({code:'custom',message:'Missing protected attachment'});
  }else if(attachments.length)ctx.addIssue({code:'custom',message:'Unexpected protected attachment'});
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
function canonicalJson(bytes:Uint8Array):unknown{
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes),value:unknown=JSON.parse(text);
  if(JSON.stringify(value)!==text)throw new Error('INVALID_INPUT');return value;
}
export async function openPackage(access:VaultAccess,id:string,rev:number,bytes:Uint8Array):Promise<VaultPackage>{
  if(bytes.length>Math.ceil((MAX_ENVELOPE_BYTES+16)*4/3)+2048)throw new Error('INVALID_INPUT');
  const plain=await openEnvelope(access.key,recordPointer(access,id,rev),
    canonicalJson(bytes),access.signal);
  try{
    const value=vaultPackage.parse(canonicalJson(plain));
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
    if(m.profileId!==ctx.profileId||m.revision!==1||m.lineage.length||m.origin!=='captured'||m.policy.egress!=='NEVER'||m.policy.sync!=='NEVER')throw new Error('INVALID_INPUT');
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
  async createDocument(ctx:OperationContext,title:string,mime:string,bytes:Uint8Array,confirmed:boolean){
    if(!confirmed||ctx.purpose!=='capture')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    const id=crypto.randomUUID(),sourceId=crypto.randomUUID(),now=new Date().toISOString();
    const prepared=await prepareVaultBlob(this.cipher,access,id,sourceId,1,bytes);
    try{
      const value=vaultRecord.parse({metadata:{schemaVersion:1,id,profileId:ctx.profileId,revision:1,kind:'document',
       policy:{storage:'VAULT',egress:'NEVER',sync:'NEVER',version:1},createdAt:now,updatedAt:now,state:'active',lineage:[],origin:'captured'},
       payload:{title,tags:[],capturedAt:now,mime,hash:prepared.plainDigest,fields:{text:'',attachmentIds:[sourceId]}}});
      const ciphertext=await sealPackage(this.cipher,access,{value,history:[],attachments:[prepared.pointer]});
      await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
        this.db.settings,this.db.vaultEnvelopes,this.db.normalRecords,this.db.mutationJournal,this.db.blobManifest,this.db.blobChunks],async()=>{
        this.check(ctx,access);
        if(await readEpoch(this.db)!==ctx.policyEpoch||await this.db.normalRecords.get([ctx.profileId,id])||
          await this.db.vaultEnvelopes.get([ctx.profileId,id]))throw new Error('CONFLICT');
        await reserveVaultBytes(this.db,ctx.profileId,ciphertext.length);
        await commitVaultBlob(this.db,prepared);
        await this.db.vaultEnvelopes.add({profileId:ctx.profileId,id,revision:1,envelopeVersion:1,ciphertext});
        this.check(ctx,access);
      }));
      return id;
    }finally{prepared.encoded.fill(0);}
  }
  async readAttachment(ctx:OperationContext,id:string,sourceId:string,confirmed:boolean){
    if(!confirmed||ctx.purpose!=='retrieve')throw new Error('POLICY_DENIED');
    identity.parse(id);identity.parse(sourceId);
    const access=await this.session.access();this.check(ctx,access);
    const row=await this.db.vaultEnvelopes.get([ctx.profileId,id]);
    if(!row||row.envelopeVersion!==1)throw new Error('POLICY_DENIED');
    await this.recheck(ctx,access,id,row.revision);
    const value=await openPackage(access,id,row.revision,row.ciphertext);
    await this.checkLineage(ctx,access,value.value);
    const pointer=value.attachments?.find(a=>a.sourceId===sourceId);
    if(!pointer||value.value.metadata.kind==='secret')throw new Error('POLICY_DENIED');
    const bytes=await readVaultBlob(this.db,access,id,pointer);
    try{await this.checkLineage(ctx,access,value.value);await this.recheck(ctx,access,id,row.revision);return bytes;}
    catch(e){bytes.fill(0);throw e;}
  }
  async read(ctx:OperationContext,id:string,intent:'manual'|'local-model',confirmed=false):Promise<VaultRecord>{
    return (await this.readPackage(ctx,id,intent,confirmed)).value;
  }
  async readCloudIntent(ctx:OperationContext,id:string,expected:number):Promise<CloudDraft|null>{
    const pack=await this.readPackage(ctx,id,'manual');
    if(pack.value.metadata.kind!=='chat'||pack.value.metadata.revision!==expected)throw new Error('STALE_OPERATION');
    return pack.deferredCloudIntent??null;
  }
  private async readPackage(ctx:OperationContext,id:string,intent:'manual'|'local-model',confirmed=false):Promise<VaultPackage>{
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
    await this.checkLineage(ctx,access,result.value);
    if(result.value.metadata.kind==='secret'&&(intent!=='manual'||!confirmed))throw new Error('POLICY_DENIED');
    return result;
  }
  private async checkLineage(ctx:OperationContext,access:VaultAccess,value:VaultRecord){
    const ancestors=await vaultLineage(this.db,access,value);
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      this.check(ctx,access);
      if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      for(const item of [value.metadata,...ancestors]){
        const row=await this.db.vaultEnvelopes.get([ctx.profileId,item.id]);
        if(!row||row.revision!==item.revision||row.envelopeVersion!==1||
          await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,item.id]).filter(j=>j.state!=='CLEANED').first())
          throw new Error('STALE_OPERATION');
      }
      this.check(ctx,access);
    }));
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
  async list(ctx:OperationContext,backupOnly=false){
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
      try{await this.checkLineage(ctx,access,value);}catch{this.check(ctx,access);if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');continue;}
      if(backupOnly&&(value.metadata.policy.egress!=='CIPHERTEXT_ONLY'))continue;
      result.push({id:row.id,revision:row.revision,kind:value.metadata.kind,
        title:value.metadata.kind==='secret'?'Protected secret':value.payload.title});
    }
    if(backupOnly)result.push(...await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.settings,this.db.normalRecords,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      this.check(ctx,access);return listPortableTombstones(this.db,ctx.profileId,'VAULT');
    })));
    await this.session.assertCurrent(access);this.check(ctx,access);return result;
  }
  async replace(ctx:OperationContext,id:string,expected:number,input:unknown,confirmed:boolean,deferredCloudIntent?:CloudDraft){
    if(!confirmed||ctx.purpose!=='mutate')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    identity.parse(id);revision.parse(expected);
    const before=await this.db.vaultEnvelopes.get([ctx.profileId,id]);
    if(!before||before.envelopeVersion!==1||before.revision!==expected)throw new Error('CONFLICT');
    const old=await openPackage(access,id,expected,before.ciphertext);
    await assertNoVaultDependents(this.db,access,id);
    const value=vaultRecord.parse(structuredClone(input)),m=value.metadata,previous=old.value.metadata;
    if(m.id!==id||m.profileId!==ctx.profileId||m.revision!==revision.parse(expected+1)||
      m.kind!==previous.kind||m.createdAt!==previous.createdAt||m.lineage.length||m.origin!=='captured'||previous.policy.egress!=='NEVER'||previous.policy.sync!=='NEVER'||JSON.stringify(m.policy)!==JSON.stringify(previous.policy)||
      (old.attachments?.length&&JSON.stringify(value.payload.fields)!==JSON.stringify(old.value.payload.fields)))
      throw new Error('INVALID_INPUT');
    const ciphertext=await sealPackage(this.cipher,access,{value,history:[...old.history,old.value],...(old.attachments?{attachments:old.attachments}:{}),...(deferredCloudIntent?{deferredCloudIntent:cloudIntentSchema.parse(deferredCloudIntent)}:{})});
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      await this.assertMutation(ctx,access,id,expected);
      const delta=ciphertext.length-before.ciphertext.length;
      if(delta)await reserveVaultBytes(this.db,ctx.profileId,delta);
      await bumpEpoch(this.db,ctx.policyEpoch);
      await this.db.vaultEnvelopes.put({...before,revision:m.revision,ciphertext});
      this.check(ctx,access);
    }));
    this.session.invalidate();notifyPolicyEpoch();return m.revision;
  }
  /** Separate explicit permission for ciphertext-only portable recovery, never sync or plaintext export. */
  async setBackupPermission(ctx:OperationContext,id:string,expected:number,enabled:boolean,confirmed:boolean){
    if(!confirmed||ctx.purpose!=='mutate')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    const row=await this.db.vaultEnvelopes.get([ctx.profileId,identity.parse(id)]);
    if(!row||row.revision!==expected||row.envelopeVersion!==1)throw new Error('CONFLICT');
    const old=await openPackage(access,id,expected,row.ciphertext),m=old.value.metadata;
    if(m.lineage.length||m.policy.sync!=='NEVER'||m.policy.egress===(enabled?'CIPHERTEXT_ONLY':'NEVER'))
      throw new Error('POLICY_DENIED');
    await assertNoVaultDependents(this.db,access,id);
    const value=vaultRecord.parse({...old.value,metadata:{...m,revision:revision.parse(expected+1),updatedAt:new Date().toISOString(),
      policy:{storage:'VAULT',egress:enabled?'CIPHERTEXT_ONLY':'NEVER',sync:'NEVER',version:revision.parse(m.policy.version+1)}}});
    const ciphertext=await sealPackage(this.cipher,access,{...old,value,history:[...old.history,old.value]});
    try{
      await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
        await this.assertMutation(ctx,access,id,expected);
        const delta=ciphertext.length-row.ciphertext.length;if(delta)await reserveVaultBytes(this.db,ctx.profileId,delta);
        await bumpEpoch(this.db,ctx.policyEpoch);
        await this.db.vaultEnvelopes.put({...row,revision:value.metadata.revision,ciphertext});
        this.check(ctx,access);
      }));
      this.session.invalidate();notifyPolicyEpoch();return value.metadata.revision;
    }finally{ciphertext.fill(0);}
  }
  /** Explicit opt-in or approved revision. Both ciphertexts are prepared outside IDB. */
  async saveWithSync(ctx:OperationContext,id:string,expected:number,input:unknown,prepared:PreparedSync,
      authorize:(ctx:OperationContext,value:VaultRecord,prepared:PreparedSync)=>boolean){
    if(ctx.purpose!=='mutate')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    const before=await this.db.vaultEnvelopes.get([ctx.profileId,identity.parse(id)]);
    if(!before||before.revision!==revision.parse(expected)||before.envelopeVersion!==1)throw new Error('CONFLICT');
    const old=await openPackage(access,id,expected,before.ciphertext);
    await assertNoVaultDependents(this.db,access,id);
    const value=vaultRecord.parse(structuredClone(input)),m=value.metadata,p=old.value.metadata;
    if(m.id!==id||m.profileId!==ctx.profileId||m.revision!==expected+1||m.kind!==p.kind||
      m.createdAt!==p.createdAt||!['note','chat'].includes(m.kind)||m.lineage.length||m.origin!=='captured'||
      m.policy.egress!=='CIPHERTEXT_ONLY'||m.policy.sync!=='CIPHERTEXT_OPT_IN'||
      m.policy.version!==p.policy.version+1||old.attachments?.length||value.payload.mime!==null||value.payload.hash!==null||
      !authorize(ctx,value,prepared))throw new Error('POLICY_DENIED');
    const ciphertext=await sealPackage(this.cipher,access,{value,history:[...old.history,old.value]});
    const result=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal,this.db.outbox],async()=>{
      await this.assertMutation(ctx,access,id,expected);
      if(!authorize(ctx,value,prepared))throw new Error('POLICY_DENIED');
      const delta=ciphertext.length-before.ciphertext.length;if(delta)await reserveVaultBytes(this.db,ctx.profileId,delta);
      const policyEpoch=await bumpEpoch(this.db,ctx.policyEpoch);
      await this.db.vaultEnvelopes.put({...before,revision:m.revision,ciphertext});
      await stageOutbox(this.db,ctx.profileId,prepared,value,policyEpoch,ctx.signal);
      this.check(ctx,access);
      return {revision:m.revision,policyEpoch};
    }));
    this.session.invalidate();notifyPolicyEpoch();return result;
  }
  async remove(ctx:OperationContext,id:string,expected:number,confirmed:boolean){
    if(!confirmed||ctx.purpose!=='mutate')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    identity.parse(id);revision.parse(expected);
    const before=await this.db.vaultEnvelopes.get([ctx.profileId,id]);
    if(!before||before.revision!==expected||before.envelopeVersion!==1)throw new Error('CONFLICT');
    const {value}=await openPackage(access,id,expected,before.ciphertext);
    const backupTier=portableDeletionTier(value.metadata);
    await assertNoVaultDependents(this.db,access,id);
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal,this.db.blobManifest,this.db.blobChunks,this.db.outbox],async()=>{
      const row=await this.assertMutation(ctx,access,id,expected);
      await fenceSyncOutbox(this.db,ctx.profileId,id,'VAULT');
      const blobs=await this.db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).toArray();
      if(blobs.some(b=>b.partition!=='VAULT'||b.backend!=='idb'))throw new Error('POLICY_DENIED');
      for(const blob of blobs){await this.db.blobChunks.where('[profileId+id]').equals([ctx.profileId,blob.id]).delete();await this.db.blobManifest.delete([ctx.profileId,blob.id]);}
      await reserveVaultBytes(this.db,ctx.profileId,-row.ciphertext.length);
      await bumpEpoch(this.db,ctx.policyEpoch);
      await this.db.vaultEnvelopes.delete([ctx.profileId,id]);
      await this.db.mutationJournal.add({profileId:ctx.profileId,id,operationId:ctx.operationId,
        revision:revision.parse(expected+1),kind:'delete',state:'CLEANED',...(backupTier===undefined?{}:{backupTier})});
      this.check(ctx,access);
    }));
    this.session.invalidate();notifyPolicyEpoch();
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
