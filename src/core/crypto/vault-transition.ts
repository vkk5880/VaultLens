import {identity,revision} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {normalRecord,documentFields} from '../storage/schema';
import type {NormalRecord,BlobManifest} from '../storage/schema';
import {readEpoch,bumpEpoch,nextSequence,digestBytes} from '../storage/transactions';
import {withWriter,notifyPolicyEpoch} from '../storage/writer-lock';
import {descendants,currentLineage} from '../knowledge/lineage';
import {logicalBytes,reserveCanonicalBytes} from '../storage/canonical-budget';
import type {VaultSession,VaultAccess} from './vault-session';
import {VaultCipher,MAX_ENVELOPE_BYTES} from './envelope';
import {vaultPackage,sealPackage,openPackage,reserveVaultBytes} from './vault-repository';
import {prepareVaultBlob,commitVaultBlob,readVaultBlob} from './vault-blob-store';
import type {PreparedVaultBlob,VaultAttachment} from './vault-blob-store';
import {readBlob} from '../storage/blob-backend';
import {rowSchema} from '../sync/outbox';
import {parseOperation} from '../sync/sync-envelope';

/** Independent record and original attachments. Ambiguous shared or derived closure is rejected before fencing. */
export class VaultTransition{
  private readonly cipher:VaultCipher;
  constructor(private readonly db:KnowledgeDb,private readonly session:VaultSession,
    private readonly current:(ctx:OperationContext)=>boolean){this.cipher=new VaultCipher(session.keys);}
  private check(ctx:OperationContext,access:VaultAccess){
    if(ctx.purpose!=='mutate'||!this.current(ctx)||!this.session.isCurrent(access)||ctx.profileId!==access.profileId||
      ctx.policyEpoch!==access.policyEpoch||ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('POLICY_DENIED');
  }
  private prepare(value:NormalRecord,history:NormalRecord[],attachments:VaultAttachment[]=[]){
    const m=value.metadata;
    const candidate=vaultPackage.parse({value:{metadata:{...m,state:'active',policy:{storage:'VAULT',egress:'NEVER',sync:'NEVER',version:revision.parse(m.policy.version+1)}},payload:value.payload},history,attachments});
    if(new TextEncoder().encode(JSON.stringify(candidate)).length>MAX_ENVELOPE_BYTES)throw new Error('QUOTA');
    return candidate;
  }
  private references(value:NormalRecord):string[]{
    if(value.metadata.kind==='document')return documentFields.parse(value.payload.fields).attachmentIds;
    if(value.metadata.kind==='dataset'){
      const fields=value.payload.fields as {attachmentId:string};
      return [identity.parse(fields.attachmentId)];
    }
    return [];
  }
  private async originals(profileId:string,id:string,value:NormalRecord,history:NormalRecord[]){
    const refs=new Set([value,...history].flatMap(v=>this.references(v)));
    const rows=await this.db.blobManifest.where('[profileId+recordId]').equals([profileId,id]).filter(m=>m.partition==='NORMAL').toArray();
    if(rows.length>10||rows.length!==refs.size||rows.some(m=>!refs.has(m.id)||m.state!=='COMMITTED'))
      throw new Error('POLICY_DENIED');
    for(const v of [value,...history])if(v.metadata.kind==='document'&&this.references(v).length){
      const ids=this.references(v);
      if(ids.length!==1||!rows.some(m=>m.id===ids[0]&&m.checksum===v.payload.hash))throw new Error('BLOB_DAMAGED');
    }
    if(refs.size){
      // The canonical Normal store assigns each allocation to one record. Detect legacy/shared references.
      await this.db.normalRecords.where('profileId').equals(profileId).each(row=>{
        if(row.id!==id&&this.references(row.value).some(ref=>refs.has(ref)))throw new Error('POLICY_DENIED');
      });
      await this.db.revisions.where('profileId').equals(profileId).each(row=>{
        if(row.id!==id&&this.references(row.value).some(ref=>refs.has(ref)))throw new Error('POLICY_DENIED');
      });
    }
    return rows;
  }
  private async fenceOutbox(ctx:OperationContext,id:string){
    const rows=await this.db.outbox.where('profileId').equals(ctx.profileId).limit(1001).toArray();
    if(rows.length>1000)throw new Error('QUOTA');
    const remote=new Map<string,{uid:string;namespace:string;recordId:string;tier:'NORMAL';generation:number}>();
    for(const raw of rows){
      const row=rowSchema.parse(raw),op=parseOperation(row.wire);
      if(op.recordId!==id||op.tier!=='NORMAL')continue;
      if(row.attempts>0||row.state!=='pending'){
        remote.set(op.uid+':'+op.namespace,{uid:op.uid,namespace:op.namespace,recordId:id,tier:'NORMAL',generation:op.generation});
      }
      await this.db.outbox.delete([ctx.profileId,row.id]);
    }
    for(const intent of remote.values())await this.db.settings.add({key:'sync:cleanup:'+ctx.profileId+':'+crypto.randomUUID(),
      value:JSON.stringify(intent)});
  }
  async fence(ctx:OperationContext,id:string,expected:number,confirmed:boolean){
    if(!confirmed)throw new Error('POLICY_DENIED');
    identity.parse(id);revision.parse(expected);
    const access=await this.session.access();this.check(ctx,access);
    const result=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.normalRecords,this.db.reverseLineage,this.db.blobManifest,this.db.outbox,
      this.db.mutationJournal,this.db.vaultEnvelopes,this.db.dirty,this.db.revisions,this.db.drafts],async()=>{
      this.check(ctx,access);
      const row=await this.db.normalRecords.get([ctx.profileId,id]),m=row?.value.metadata;
      if(await readEpoch(this.db)!==ctx.policyEpoch||!row||!m||m.revision!==expected||m.state!=='active'||
        m.lineage.length||!await currentLineage(this.db,m)||
        (await descendants(this.db,ctx.profileId,id)).length!==1||
        await this.db.drafts.where('[profileId+recordId]').equals([ctx.profileId,id]).first()||
        await this.db.vaultEnvelopes.get([ctx.profileId,id])||
        await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first())
        throw new Error('POLICY_DENIED');
      const rev=revision.parse(expected+1);
      const value=normalRecord.parse({...row.value,metadata:{...m,state:'superseded',revision:rev,updatedAt:new Date().toISOString()}});
      const history=await this.db.revisions.where('[profileId+id]').equals([ctx.profileId,id]).limit(257).toArray();
      if(history.length>256)throw new Error('QUOTA');
      const originals=await this.originals(ctx.profileId,id,value,history.map(h=>h.value));
      // Preflight envelope size with a bounded pointer estimate; actual pointers are created after fencing.
      const pointerBytes=originals.length*512;
      if(new TextEncoder().encode(JSON.stringify({value,history:history.map(h=>h.value)})).length+pointerBytes>MAX_ENVELOPE_BYTES)
        throw new Error('QUOTA');
      await this.fenceOutbox(ctx,id);
      const policyEpoch=await bumpEpoch(this.db,ctx.policyEpoch);
      await reserveCanonicalBytes(this.db,ctx.profileId,logicalBytes(value)-logicalBytes(row.value),true);
      await this.db.normalRecords.put({...row,value,policyEpoch});
      await this.db.dirty.put({profileId:ctx.profileId,id,revision:rev,policyEpoch,sequence:await nextSequence(this.db,ctx.profileId)});
      await this.db.mutationJournal.add({profileId:ctx.profileId,id,operationId:ctx.operationId,revision:rev,kind:'transition',state:'FENCED'});
      this.check(ctx,access);
      return {operationId:ctx.operationId,revision:rev,policyEpoch};
    }));
    // Fence invalidates the old unlock; resume requires a fresh unlock at the durable epoch.
    this.session.invalidate();notifyPolicyEpoch();return result;
  }
  async resume(ctx:OperationContext,operationId:string){
    identity.parse(operationId);
    const access=await this.session.access();this.check(ctx,access);
    const snapshot=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[
      this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.revisions,this.db.vaultEnvelopes,this.db.blobManifest],async()=>{
      this.check(ctx,access);
      if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      const j=await this.db.mutationJournal.get([ctx.profileId,operationId]);
      if(!j||j.kind!=='transition'||!['FENCED','STAGED','COMMITTED'].includes(j.state))throw new Error('POLICY_DENIED');
      const row=await this.db.normalRecords.get([ctx.profileId,j.id]);
      if(!row||row.value.metadata.state!=='superseded'||row.value.metadata.revision!==j.revision)throw new Error('CONFLICT');
      if(j.state==='COMMITTED')return {j,row,history:[],sealed:undefined,originals:[]};
      const history=await this.db.revisions.where('[profileId+id]').equals([ctx.profileId,j.id]).limit(257).toArray();
      if(history.length>256)throw new Error('QUOTA');
      return {j,row,history:history.map(h=>h.value),sealed:await this.db.vaultEnvelopes.get([ctx.profileId,j.id]),
        originals:await this.originals(ctx.profileId,j.id,row.value,history.map(h=>h.value))};
    }));
    const {j,row}=snapshot;
    if(j.state==='COMMITTED')return this.handoff(ctx,j.id,j.revision,operationId);
    if(j.state==='FENCED'){
      const prepared:PreparedVaultBlob[]=[];
      try{
        for(const original of snapshot.originals){
          const bytes=await readBlob(this.db,original.backend,ctx.profileId,original.id,original.bytes);
          try{
            if(await digestBytes(bytes)!==original.checksum)throw new Error('BLOB_DAMAGED');
            prepared.push(await prepareVaultBlob(this.cipher,access,j.id,original.id,j.revision,bytes));
          }finally{bytes.fill(0);}
        }
        const value=this.prepare(row.value,snapshot.history,prepared.map(b=>b.pointer));
        const ciphertext=await sealPackage(this.cipher,access,value);
        await openPackage(access,j.id,j.revision,ciphertext);
        await this.writeStage(ctx,access,operationId,j.id,j.revision,ciphertext,prepared,snapshot.originals);
      }finally{for(const item of prepared)item.encoded.fill(0);}
    }else{
      if(!snapshot.sealed||snapshot.sealed.revision!==j.revision||snapshot.sealed.envelopeVersion!==1)throw new Error('POLICY_DENIED');
      const verified=await openPackage(access,j.id,j.revision,snapshot.sealed.ciphertext);
      for(const pointer of verified.attachments??[]){const bytes=await readVaultBlob(this.db,access,j.id,pointer);bytes.fill(0);}
    }
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.vaultEnvelopes],async()=>{
      this.check(ctx,access);
      const current=await this.db.mutationJournal.get([ctx.profileId,operationId]),
        normal=await this.db.normalRecords.get([ctx.profileId,j.id]),sealed=await this.db.vaultEnvelopes.get([ctx.profileId,j.id]);
      if(await readEpoch(this.db)!==ctx.policyEpoch||current?.state!=='STAGED'||current.revision!==j.revision||
        normal?.value.metadata.revision!==j.revision||normal.value.metadata.state!=='superseded'||sealed?.revision!==j.revision)
        throw new Error('STALE_OPERATION');
      await this.db.mutationJournal.put({...current,state:'COMMITTED'});this.check(ctx,access);
    }));
    return this.handoff(ctx,j.id,j.revision,operationId);
  }
  private handoff(ctx:OperationContext,id:string,rev:number,operationId:string){
    return {profileId:ctx.profileId,id,revision:rev,operationId,policyEpoch:ctx.policyEpoch,
      state:'COMMITTED' as const,targetStorage:'VAULT' as const};
  }
  private async writeStage(ctx:OperationContext,access:VaultAccess,operationId:string,id:string,rev:number,ciphertext:Uint8Array,prepared:PreparedVaultBlob[],originals:BlobManifest[]){
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.vaultEnvelopes,this.db.blobManifest,this.db.blobChunks],async()=>{
      this.check(ctx,access);
      const journal=await this.db.mutationJournal.get([ctx.profileId,operationId]),row=await this.db.normalRecords.get([ctx.profileId,id]);
      if(await readEpoch(this.db)!==ctx.policyEpoch||journal?.state!=='FENCED'||journal.revision!==rev||
        row?.value.metadata.revision!==rev||row.value.metadata.state!=='superseded'||await this.db.vaultEnvelopes.get([ctx.profileId,id]))
        throw new Error('STALE_OPERATION');
      for(const original of originals){
        const current=await this.db.blobManifest.get([ctx.profileId,original.id]);
        if(!current||current.checksum!==original.checksum||current.state!=='COMMITTED'||current.partition!=='NORMAL')
          throw new Error('STALE_OPERATION');
      }
      await reserveVaultBytes(this.db,ctx.profileId,ciphertext.length);
      for(const item of prepared)await commitVaultBlob(this.db,item);
      await this.db.vaultEnvelopes.add({profileId:ctx.profileId,id,revision:rev,envelopeVersion:1,ciphertext});
      await this.db.mutationJournal.put({...journal,state:'STAGED'});this.check(ctx,access);
    }));
  }
}
