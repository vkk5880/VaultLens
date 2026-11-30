import {identity,revision} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {cloudIntentSchema} from '../knowledge/cloud-drafts';
import type {CloudDraft} from '../knowledge/cloud-drafts';
import {readEpoch,bumpEpoch} from '../storage/transactions';
import {documentFields,threadSchema} from '../storage/schema';
import {withWriter,notifyPolicyEpoch} from '../storage/writer-lock';
import {VaultCipher} from './envelope';
import type {VaultAccess,VaultSession} from './vault-session';
import {prepareVaultBlob,commitVaultBlob,readVaultBlob} from './vault-blob-store';
import {stageOutbox} from '../sync/outbox';
import type {PreparedSync} from '../sync/sync-crypto';
import {vaultLineage,assertNoVaultDependents} from './vault-lineage';
import {portableDeletionTier,listPortableTombstones} from '../storage/backup-tombstones';
import {fenceSyncOutbox} from '../sync/cleanup-intent';
import {vaultRecord,vaultPackage,recordPointer,sealPackage,openPackage,reserveVaultBytes} from './vault-package';
import type {VaultRecord,VaultPackage} from './vault-package';

export {vaultRecord,vaultPackage,recordPointer,sealPackage,openPackage,reserveVaultBytes};
export type {VaultRecord,VaultPackage};

const MAX_LOCAL_AI_ATTACHMENT_BYTES=64*1024;
const MAX_LOCAL_AI_ATTACHMENT_ENCODED_BYTES=128*1024;

export type UnlockedVaultRagItem=Readonly<{
  id:string;
  profileId:string;
  revision:number;
  policyVersion:number;
  kind:'note'|'chat'|'document'|'secret';
  title:string;
  text:string;
  tags:readonly string[];
  updatedAt:string;
}>;

function isPreviewableTextMime(mime:string|null):boolean{
  if(mime===null)return false;
  const base=mime.split(';')[0]?.trim().toLowerCase()??'';
  return base.startsWith('text/')||base==='application/json'||base==='application/xml';
}

function extractChatText(fields:VaultRecord['payload']['fields']):string{
  const parsed=threadSchema.safeParse(fields);
  if(parsed.success&&parsed.data.turns.length>0){
    return parsed.data.turns
      .map(turn=>`${turn.role==='user'?'User':'Assistant'}: ${turn.text}`)
      .join('\n');
  }
  return fields.text;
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
    const allowedPurpose=intent==='manual'
      ? ctx.purpose==='retrieve'
      : intent==='local-model'&&(ctx.purpose==='retrieve'||ctx.purpose==='infer');
    if(!allowedPurpose)throw new Error('POLICY_DENIED');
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
    if(result.value.metadata.kind==='secret'&&intent==='manual'&&!confirmed)throw new Error('POLICY_DENIED');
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
  private async listActiveEnvelopes(ctx:OperationContext,access:VaultAccess){
    return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      this.check(ctx,access);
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
  }
  private async extractDocumentText(ctx:OperationContext,access:VaultAccess,id:string,rev:number,pack:VaultPackage):Promise<string>{
    const {value,attachments}=pack;
    const parts:string[]=[];
    if(value.payload.fields.text.length>0)parts.push(value.payload.fields.text);
    if(isPreviewableTextMime(value.payload.mime)&&attachments?.length){
      const docFields=documentFields.safeParse(value.payload.fields);
      const activeIds=docFields.success?docFields.data.attachmentIds:[];
      for(const pointer of attachments){
        if(!activeIds.includes(pointer.sourceId))continue;
        const manifest=await this.db.blobManifest.get([access.profileId,pointer.id]);
        if(manifest&&manifest.bytes>MAX_LOCAL_AI_ATTACHMENT_ENCODED_BYTES)continue;
        const bytes=await readVaultBlob(this.db,access,id,pointer);
        try{
          await this.recheck(ctx,access,id,rev);
          if(bytes.length<=MAX_LOCAL_AI_ATTACHMENT_BYTES){
            try{
              const decoded=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
              if(decoded.length>0)parts.push(decoded);
            }catch{/* Non-UTF-8 attachment content is skipped for Local AI text RAG. */}
          }
        }finally{bytes.fill(0);}
      }
    }
    return parts.join('\n');
  }
  /** Reads unlocked Vault records strictly in memory for on-device Local AI RAG without persisting plaintext. */
  async listUnlockedForLocalAI(ctx:OperationContext):Promise<readonly UnlockedVaultRagItem[]>{
    if(ctx.purpose!=='retrieve'&&ctx.purpose!=='infer')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    const rows=await this.listActiveEnvelopes(ctx,access);
    const result:UnlockedVaultRagItem[]=[];
    let size=0;
    for(const row of rows){
      size+=row.ciphertext.length;if(size>16*1024*1024)throw new Error('QUOTA');
      const pack=await openPackage(access,row.id,row.revision,row.ciphertext);
      const {value}=pack;
      try{await this.checkLineage(ctx,access,value);}catch{this.check(ctx,access);if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');continue;}
      const kind=value.metadata.kind;
      if(kind!=='note'&&kind!=='chat'&&kind!=='document'&&kind!=='secret')continue;
      const title=kind==='secret'?(value.payload.title||'Protected secret'):value.payload.title;
      const text=kind==='chat'
        ? extractChatText(value.payload.fields)
        : kind==='document'
          ? await this.extractDocumentText(ctx,access,row.id,row.revision,pack)
          : value.payload.fields.text;
      result.push(Object.freeze({
        id:value.metadata.id,
        profileId:value.metadata.profileId,
        revision:value.metadata.revision,
        policyVersion:value.metadata.policy.version,
        kind,
        title,
        text,
        tags:Object.freeze([...value.payload.tags]),
        updatedAt:value.metadata.updatedAt,
      }));
    }
    await this.session.assertCurrent(access);this.check(ctx,access);
    return Object.freeze(result);
  }
  async list(ctx:OperationContext,backupOnly=false){
    if(ctx.purpose!=='retrieve')throw new Error('POLICY_DENIED');
    const access=await this.session.access();this.check(ctx,access);
    const rows=await this.listActiveEnvelopes(ctx,access);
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
    const nextEpoch=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
      await this.assertMutation(ctx,access,id,expected);
      const delta=ciphertext.length-before.ciphertext.length;
      if(delta)await reserveVaultBytes(this.db,ctx.profileId,delta);
      const epoch=await bumpEpoch(this.db,ctx.policyEpoch);
      await this.db.vaultEnvelopes.put({...before,revision:m.revision,ciphertext});
      this.check(ctx,access);
      return epoch;
    }));
    this.session.advanceEpoch(access,nextEpoch);notifyPolicyEpoch(this.session.token);return m.revision;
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
      const nextEpoch=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal],async()=>{
        await this.assertMutation(ctx,access,id,expected);
        const delta=ciphertext.length-row.ciphertext.length;if(delta)await reserveVaultBytes(this.db,ctx.profileId,delta);
        const epoch=await bumpEpoch(this.db,ctx.policyEpoch);
        await this.db.vaultEnvelopes.put({...row,revision:value.metadata.revision,ciphertext});
        this.check(ctx,access);
        return epoch;
      }));
      this.session.advanceEpoch(access,nextEpoch);notifyPolicyEpoch(this.session.token);return value.metadata.revision;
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
    this.session.advanceEpoch(access,result.policyEpoch);notifyPolicyEpoch(this.session.token);return result;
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
    const nextEpoch=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.vaultEnvelopes,this.db.mutationJournal,this.db.blobManifest,this.db.blobChunks,this.db.outbox],async()=>{
      const row=await this.assertMutation(ctx,access,id,expected);
      await fenceSyncOutbox(this.db,ctx.profileId,id,'VAULT');
      const blobs=await this.db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).toArray();
      if(blobs.some(b=>b.partition!=='VAULT'||b.backend!=='idb'))throw new Error('POLICY_DENIED');
      for(const blob of blobs){await this.db.blobChunks.where('[profileId+id]').equals([ctx.profileId,blob.id]).delete();await this.db.blobManifest.delete([ctx.profileId,blob.id]);}
      await reserveVaultBytes(this.db,ctx.profileId,-row.ciphertext.length);
      const epoch=await bumpEpoch(this.db,ctx.policyEpoch);
      await this.db.vaultEnvelopes.delete([ctx.profileId,id]);
      await this.db.mutationJournal.add({profileId:ctx.profileId,id,operationId:ctx.operationId,
        revision:revision.parse(expected+1),kind:'delete',state:'CLEANED',...(backupTier===undefined?{}:{backupTier})});
      this.check(ctx,access);
      return epoch;
    }));
    this.session.advanceEpoch(access,nextEpoch);notifyPolicyEpoch(this.session.token);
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
