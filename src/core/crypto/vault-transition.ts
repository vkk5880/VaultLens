import {identity,revision} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {normalRecord,documentFields,threadSchema} from '../storage/schema';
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
import {transitionGroup,groupKey,ownerKey,readTransitionGroup} from '../knowledge/transition-group';
import type {TransitionEntry} from '../knowledge/transition-group';
import type {Source} from '../contracts/domain';

/** All current descendants in a closed lineage graph are fenced together. Ambiguous ownership is rejected. */
export class VaultTransition{
  private readonly cipher:VaultCipher;
  constructor(private readonly db:KnowledgeDb,private readonly session:VaultSession,
    private readonly current:(ctx:OperationContext)=>boolean){this.cipher=new VaultCipher(session.keys);}
  private check(ctx:OperationContext,access:VaultAccess){
    if(ctx.purpose!=='mutate'||!this.current(ctx)||!this.session.isCurrent(access)||ctx.profileId!==access.profileId||
      ctx.policyEpoch!==access.policyEpoch||ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('POLICY_DENIED');
  }
  private prepare(value:NormalRecord,history:NormalRecord[],attachments:VaultAttachment[]=[],group:TransitionEntry[]=[]){
    const m=value.metadata;
    const map=(ref:Source):Source=>{
      const target=group.find(entry=>entry.id===ref.id);
      if(!target||target.revision!==ref.revision+1||target.policyVersion!==ref.policyVersion+1)throw new Error('STALE_OPERATION');
      return {...ref,revision:target.revision,policyVersion:target.policyVersion};
    };
    const lineage=m.lineage.map(map);
    const rebindTurnBlock=<B extends NonNullable<ReturnType<typeof threadSchema.parse>['turns'][number]['blocks']>[number]>(block:B):B=>{
      const nextSources=block.sources.map(map);
      if(block.kind==='reference-preview')return {...block,sources:nextSources,source:map(block.source)};
      if('meta' in block&&block.meta?.datasetId){
        const dsTarget=group.find(entry=>entry.id===block.meta?.datasetId);
        if(dsTarget)return {...block,sources:nextSources,meta:{...block.meta,revision:dsTarget.revision}};
      }
      return {...block,sources:nextSources};
    };
    const fields=m.kind==='chat'?(()=>{const thread=threadSchema.parse(value.payload.fields);
      return {...thread,turns:thread.turns.map(turn=>({...turn,evidence:turn.evidence.map(map),
        ...(turn.blocks!==undefined?{blocks:turn.blocks.map(rebindTurnBlock)}:{})}))};
    })():value.payload.fields;
    const candidate=vaultPackage.parse({value:{metadata:{...m,lineage,state:'active',
      policy:{storage:'VAULT',egress:'NEVER',sync:'NEVER',version:revision.parse(m.policy.version+1)}},
      payload:{...value.payload,fields}},history,attachments});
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
      if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      const ids=await descendants(this.db,ctx.profileId,id);
      if(ids.length>32)throw new Error('QUOTA');
      const entries:TransitionEntry[]=[],snapshots=[];
      for(const target of ids){
        const row=await this.db.normalRecords.get([ctx.profileId,target]),m=row?.value.metadata;
        if(!row||!m||m.state!=='active'||(target===id&&m.revision!==expected)||
          m.lineage.some(ref=>!ids.includes(ref.id))||!await currentLineage(this.db,m)||
          await this.db.drafts.where('[profileId+recordId]').equals([ctx.profileId,target]).first()||
          await this.db.vaultEnvelopes.get([ctx.profileId,target])||
          await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,target]).filter(j=>j.state!=='CLEANED').first())
          throw new Error('POLICY_DENIED');
        const rev=revision.parse(m.revision+1),operationId=target===id?ctx.operationId:crypto.randomUUID();
        const value=normalRecord.parse({...row.value,metadata:{...m,state:'superseded',revision:rev,updatedAt:new Date().toISOString()}});
        const history=await this.db.revisions.where('[profileId+id]').equals([ctx.profileId,target]).limit(257).toArray();
        if(history.length>256)throw new Error('QUOTA');
        const originals=await this.originals(ctx.profileId,target,value,history.map(h=>h.value));
        if(new TextEncoder().encode(JSON.stringify({value,history:history.map(h=>h.value)})).length+originals.length*512>MAX_ENVELOPE_BYTES)
          throw new Error('QUOTA');
        entries.push({id:target,revision:rev,policyVersion:revision.parse(m.policy.version+1),operationId});
        snapshots.push({row,value,operationId});
      }
      const group=transitionGroup.parse({root:ctx.operationId,entries});
      const policyEpoch=await bumpEpoch(this.db,ctx.policyEpoch);
      for(const {row,value,operationId} of snapshots){
        const {id:target,revision:rev}=value.metadata;
        await this.fenceOutbox(ctx,target);
        await reserveCanonicalBytes(this.db,ctx.profileId,logicalBytes(value)-logicalBytes(row.value),true);
        await this.db.normalRecords.put({...row,value,policyEpoch});
        await this.db.dirty.put({profileId:ctx.profileId,id:target,revision:rev,policyEpoch,sequence:await nextSequence(this.db,ctx.profileId)});
        await this.db.mutationJournal.add({profileId:ctx.profileId,id:target,operationId,revision:rev,kind:'transition',state:'FENCED'});
        await this.db.settings.add({key:ownerKey(ctx.profileId,operationId),value:ctx.operationId});
      }
      await this.db.settings.add({key:groupKey(ctx.profileId,ctx.operationId),value:JSON.stringify(group)});
      this.check(ctx,access);
      return {operationId:ctx.operationId,revision:revision.parse(expected+1),policyEpoch};
    }));
    this.session.invalidate();notifyPolicyEpoch();return result;
  }
  async resume(ctx:OperationContext,operationId:string){
    identity.parse(operationId);
    const access=await this.session.access();this.check(ctx,access);
    const group=await readTransitionGroup(this.db,ctx.profileId,operationId);
    const rootId=group?.root??operationId;
    const root=await this.db.mutationJournal.get([ctx.profileId,rootId]);
    if(!root||root.kind!=='transition'||root.state==='CLEANED')throw new Error('POLICY_DENIED');
    if(root.state==='COMMITTED')return this.handoff(ctx,root.id,root.revision,rootId);
    const operations=group?.entries.map(entry=>entry.operationId)??[rootId];
    for(const op of operations)await this.stage(ctx,access,op,group?.entries??[]);
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.vaultEnvelopes],async()=>{
      this.check(ctx,access);
      if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      for(const op of operations){
        const current=await this.db.mutationJournal.get([ctx.profileId,op]);
        if(!current||current.kind!=='transition'||current.state!=='STAGED')throw new Error('STALE_OPERATION');
        const normal=await this.db.normalRecords.get([ctx.profileId,current.id]),sealed=await this.db.vaultEnvelopes.get([ctx.profileId,current.id]);
        if(normal?.value.metadata.revision!==current.revision||normal.value.metadata.state!=='superseded'||sealed?.revision!==current.revision)
          throw new Error('STALE_OPERATION');
        await this.db.mutationJournal.put({...current,state:'COMMITTED'});
      }
      this.check(ctx,access);
    }));
    return this.handoff(ctx,root.id,root.revision,rootId);
  }
  private async stage(ctx:OperationContext,access:VaultAccess,operationId:string,group:TransitionEntry[]){
    const snapshot=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[
      this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.revisions,this.db.vaultEnvelopes,this.db.blobManifest],async()=>{
      this.check(ctx,access);
      if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      const j=await this.db.mutationJournal.get([ctx.profileId,operationId]);
      if(!j||j.kind!=='transition'||!['FENCED','STAGED'].includes(j.state))throw new Error('POLICY_DENIED');
      const entry=group.find(e=>e.operationId===operationId);
      if(group.length&&(!entry||entry.id!==j.id||entry.revision!==j.revision))throw new Error('STALE_OPERATION');
      const row=await this.db.normalRecords.get([ctx.profileId,j.id]);
      if(!row||row.value.metadata.state!=='superseded'||row.value.metadata.revision!==j.revision)throw new Error('CONFLICT');
      const history=await this.db.revisions.where('[profileId+id]').equals([ctx.profileId,j.id]).limit(257).toArray();
      if(history.length>256)throw new Error('QUOTA');
      return {j,row,history:history.map(h=>h.value),sealed:await this.db.vaultEnvelopes.get([ctx.profileId,j.id]),
        originals:await this.originals(ctx.profileId,j.id,row.value,history.map(h=>h.value))};
    }));
    const {j,row}=snapshot;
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
        const value=this.prepare(row.value,snapshot.history,prepared.map(b=>b.pointer),group);
        const ciphertext=await sealPackage(this.cipher,access,value);
        await openPackage(access,j.id,j.revision,ciphertext);
        await this.writeStage(ctx,access,operationId,j.id,j.revision,ciphertext,prepared,snapshot.originals);
      }finally{for(const item of prepared)item.encoded.fill(0);}
    }else{
      if(!snapshot.sealed||snapshot.sealed.revision!==j.revision||snapshot.sealed.envelopeVersion!==1)throw new Error('POLICY_DENIED');
      const verified=await openPackage(access,j.id,j.revision,snapshot.sealed.ciphertext);
      for(const pointer of verified.attachments??[]){const bytes=await readVaultBlob(this.db,access,j.id,pointer);bytes.fill(0);}
    }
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
