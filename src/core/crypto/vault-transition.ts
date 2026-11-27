import {identity,revision} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {KnowledgeDb} from '../storage/db';
import {normalRecord} from '../storage/schema';
import type {NormalRecord} from '../storage/schema';
import {readEpoch,bumpEpoch,nextSequence} from '../storage/transactions';
import {withWriter,notifyPolicyEpoch} from '../storage/writer-lock';
import {descendants,currentLineage} from '../knowledge/lineage';
import {logicalBytes,reserveCanonicalBytes} from '../storage/canonical-budget';
import type {VaultSession,VaultAccess} from './vault-session';
import {VaultCipher,MAX_ENVELOPE_BYTES} from './envelope';
import {vaultPackage,sealPackage,openPackage,reserveVaultBytes} from './vault-repository';

/** Text-only transition slice. Attachment/lineage/sync closure must be implemented before broad activation. */
export class VaultTransition{
  private readonly cipher:VaultCipher;
  constructor(private readonly db:KnowledgeDb,private readonly session:VaultSession,
    private readonly current:(ctx:OperationContext)=>boolean){this.cipher=new VaultCipher(session.keys);}
  private check(ctx:OperationContext,access:VaultAccess){
    if(ctx.purpose!=='mutate'||!this.current(ctx)||!this.session.isCurrent(access)||ctx.profileId!==access.profileId||
      ctx.policyEpoch!==access.policyEpoch||ctx.signal.aborted||performance.now()>=ctx.deadline)throw new Error('POLICY_DENIED');
  }
  private prepare(value:NormalRecord,history:NormalRecord[]){
    const m=value.metadata;
    const candidate=vaultPackage.parse({value:{metadata:{...m,state:'active',policy:{storage:'VAULT',egress:'NEVER',sync:'NEVER',version:revision.parse(m.policy.version+1)}},payload:value.payload},history});
    if(new TextEncoder().encode(JSON.stringify(candidate)).length>MAX_ENVELOPE_BYTES)throw new Error('QUOTA');
    return candidate;
  }
  async fence(ctx:OperationContext,id:string,expected:number,confirmed:boolean){
    if(!confirmed)throw new Error('POLICY_DENIED');
    identity.parse(id);revision.parse(expected);
    const access=await this.session.access();this.check(ctx,access);
    const result=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.normalRecords,this.db.reverseLineage,this.db.blobManifest,this.db.outbox,
      this.db.mutationJournal,this.db.vaultEnvelopes,this.db.dirty,this.db.revisions],async()=>{
      this.check(ctx,access);
      const row=await this.db.normalRecords.get([ctx.profileId,id]),m=row?.value.metadata;
      if(await readEpoch(this.db)!==ctx.policyEpoch||!row||!m||m.revision!==expected||m.state!=='active'||
        !['note','chat'].includes(m.kind)||m.policy.sync!=='NEVER'||m.lineage.length||!await currentLineage(this.db,m)||
        row.value.payload.mime!==null||row.value.payload.hash!==null||
        (await descendants(this.db,ctx.profileId,id)).length!==1||
        await this.db.blobManifest.where('[profileId+recordId]').equals([ctx.profileId,id]).first()||
        await this.db.outbox.where('profileId').equals(ctx.profileId).first()||
        await this.db.vaultEnvelopes.get([ctx.profileId,id])||
        await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first())
        throw new Error('POLICY_DENIED');
      const rev=revision.parse(expected+1);
      const value=normalRecord.parse({...row.value,metadata:{...m,state:'superseded',revision:rev,updatedAt:new Date().toISOString()}});
      const history=await this.db.revisions.where('[profileId+id]').equals([ctx.profileId,id]).limit(257).toArray();
      if(history.length>256)throw new Error('QUOTA');
      this.prepare(value,history.map(h=>h.value));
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
      this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.revisions,this.db.vaultEnvelopes],async()=>{
      this.check(ctx,access);
      if(await readEpoch(this.db)!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      const j=await this.db.mutationJournal.get([ctx.profileId,operationId]);
      if(!j||j.kind!=='transition'||!['FENCED','STAGED','COMMITTED'].includes(j.state))throw new Error('POLICY_DENIED');
      const row=await this.db.normalRecords.get([ctx.profileId,j.id]);
      if(!row||row.value.metadata.state!=='superseded'||row.value.metadata.revision!==j.revision)throw new Error('CONFLICT');
      const history=await this.db.revisions.where('[profileId+id]').equals([ctx.profileId,j.id]).limit(257).toArray();
      if(history.length>256)throw new Error('QUOTA');
      return {j,row,history:history.map(h=>h.value),sealed:await this.db.vaultEnvelopes.get([ctx.profileId,j.id])};
    }));
    const {j,row}=snapshot;
    if(j.state==='COMMITTED')return this.handoff(ctx,j.id,j.revision,operationId);
    if(j.state==='FENCED'){
      const value=this.prepare(row.value,snapshot.history);
      const ciphertext=await sealPackage(this.cipher,access,value);
      await openPackage(access,j.id,j.revision,ciphertext);
      await this.writeStage(ctx,access,operationId,j.id,j.revision,ciphertext);
    }else{
      if(!snapshot.sealed||snapshot.sealed.revision!==j.revision||snapshot.sealed.envelopeVersion!==1)throw new Error('POLICY_DENIED');
      await openPackage(access,j.id,j.revision,snapshot.sealed.ciphertext);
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
  private async writeStage(ctx:OperationContext,access:VaultAccess,operationId:string,id:string,rev:number,ciphertext:Uint8Array){
    await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.settings,this.db.normalRecords,this.db.mutationJournal,this.db.vaultEnvelopes],async()=>{
      this.check(ctx,access);
      const journal=await this.db.mutationJournal.get([ctx.profileId,operationId]),row=await this.db.normalRecords.get([ctx.profileId,id]);
      if(await readEpoch(this.db)!==ctx.policyEpoch||journal?.state!=='FENCED'||journal.revision!==rev||
        row?.value.metadata.revision!==rev||row.value.metadata.state!=='superseded'||await this.db.vaultEnvelopes.get([ctx.profileId,id]))
        throw new Error('STALE_OPERATION');
      await reserveVaultBytes(this.db,ctx.profileId,ciphertext.length);
      await this.db.vaultEnvelopes.add({profileId:ctx.profileId,id,revision:rev,envelopeVersion:1,ciphertext});
      await this.db.mutationJournal.put({...journal,state:'STAGED'});this.check(ctx,access);
    }));
  }
}
