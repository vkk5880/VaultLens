import type { OperationContext } from '../contracts/runtime';
import type { Policy, RecordMetadata, Source } from '../contracts/domain';
import { identity, revision, source, matchesSource, policy } from '../contracts/domain';
import { normalRecord,documentFields } from '../storage/schema';
import type { NormalRecord, ReceiptRow, ProposalRow, BlobManifest } from '../storage/schema';
import type { KnowledgeDb } from '../storage/db';
import { readEpoch, bumpEpoch, nextSequence, digestBytes } from '../storage/transactions';
import { withWriter,notifyPolicyEpoch } from '../storage/writer-lock';
import { currentLineage } from './lineage';
import {eligibleSourcesCurrent} from '../policy/eligible-retrieval';
import {privateOnContentChange} from '../policy/policy-change';
import type {ResultCommitGuard} from '../policy/result-commit';
import {logicalBytes,reserveCanonicalBytes} from '../storage/canonical-budget';
import { normalizedSourceText,validateSourceLocator } from './provenance';
import {proposalSchema,reviewProposal} from './extraction';
import {portableDeletionTier} from '../storage/backup-tombstones';
import {fenceSyncOutbox} from '../sync/cleanup-intent';
import {stageOutbox} from '../sync/outbox';
import type {PreparedSync} from '../sync/sync-crypto';

/** Internal host boundary; only the policy coordinator may construct this adapter. */
export interface RepositoryAuthority {
  current(ctx: OperationContext): boolean;
  allows(ctx: OperationContext, metadata: RecordMetadata, operation: 'read'|'write', effective: Policy): boolean;
  /** Group 03 alone validates the frozen exact cloud retrieval scope. Default is deny. */
  allowsReceipt?(ctx:OperationContext,receipt:Readonly<ReceiptRow>):boolean;
  allowsCloudScope?(ctx:OperationContext,sources:readonly Source[],publicQuery:string):boolean;
  /** Explicit host-reviewed policy edit, not ordinary mutation or model proposal. */
  allowsPolicyChange?(ctx:OperationContext,before:RecordMetadata,after:RecordMetadata):boolean;
  /** Host must attest exact user-approved ciphertext sync and selected account; default deny. */
  allowsSync?(ctx:OperationContext,value:NormalRecord,prepared:PreparedSync):boolean;
}
export class KnowledgeRepository {
  constructor(private readonly db: KnowledgeDb, private readonly authority: RepositoryAuthority) {}
  private assertCurrent(ctx: OperationContext) {
    if (ctx.signal.aborted || performance.now() >= ctx.deadline || !this.authority.current(ctx)) throw new Error('STALE_OPERATION');
  }
  async allowed(ctx: OperationContext, metadata: RecordMetadata, operation: 'read'|'write') {
    if (metadata.profileId !== ctx.profileId || metadata.policy.storage !== 'NORMAL' || metadata.kind === 'secret') return false;
    const effective = await currentLineage(this.db,metadata);
    if (!effective || effective.storage !== 'NORMAL') return false;
    if (operation === 'write' && (effective.egress !== metadata.policy.egress || effective.sync !== metadata.policy.sync)) return false;
    return this.authority.allows(ctx,metadata,operation,effective);
  }
  async read(ctx: OperationContext, id: string): Promise<NormalRecord | null> {
    identity.parse(id); this.assertCurrent(ctx);
    return withWriter(ctx.profileId,ctx.signal,() => this.db.transaction('r',[this.db.normalRecords,this.db.settings],async () => {
      if (await readEpoch(this.db) !== ctx.policyEpoch) throw new Error('STALE_OPERATION');
      const row = await this.db.normalRecords.get([ctx.profileId,id]);
      const result = row && await this.allowed(ctx,row.value.metadata,'read') ? normalRecord.parse(row.value) : null;
      this.assertCurrent(ctx); return result;
    }));
  }
  /** Local, bounded snapshot. Cloud retrieval requires the separate Group 03 scope broker. */
  async scanLocal(ctx: OperationContext, limit = 1000): Promise<{ records: NormalRecord[]; partial: boolean }> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('INVALID_INPUT');
    this.assertCurrent(ctx);
    return withWriter(ctx.profileId,ctx.signal,() => this.db.transaction('r',[this.db.normalRecords,this.db.settings],async () => {
      if (await readEpoch(this.db) !== ctx.policyEpoch) throw new Error('STALE_OPERATION');
      const rows = await this.db.normalRecords.where('profileId').equals(ctx.profileId).limit(limit+1).toArray();
      const records: NormalRecord[] = [];
      let bytes=0, budgetExceeded=false;
      for (const row of rows.slice(0,limit)) {
        this.assertCurrent(ctx);
        if (await this.allowed(ctx,row.value.metadata,'read')) {
          const value=normalRecord.parse(row.value);
          const size=new TextEncoder().encode(JSON.stringify(value)).length;
          if(bytes+size>8*1024*1024){budgetExceeded=true;break;}
          bytes+=size;records.push(value);
        }
      }
      this.assertCurrent(ctx);
      return {records,partial:budgetExceeded||rows.length>limit};
    }));
  }
  async readExactApproved(ctx:OperationContext,sources:readonly Source[],publicQuery:string):Promise<{source:Source;text:string}[]> {
    const parsed=source.array().min(1).max(20).safeParse(sources);
    if(!parsed.success)throw new Error('POLICY_DENIED');
    sources=Object.freeze(parsed.data.map(ref=>Object.freeze({...ref,...(ref.offsets?{offsets:Object.freeze({...ref.offsets})}:{})})));
    if(typeof publicQuery!=='string'||publicQuery.length>512||!sources.length||sources.length>20||!this.authority.allowsCloudScope?.(ctx,sources,publicQuery))throw new Error('POLICY_DENIED');
    this.assertCurrent(ctx);
    return withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('r',[this.db.normalRecords,this.db.settings,this.db.mutationJournal],async()=>{
      if(!await eligibleSourcesCurrent(this.db,ctx,sources)||!this.authority.allowsCloudScope?.(ctx,sources,publicQuery))throw new Error('POLICY_DENIED');
      const records:{source:Source;text:string}[]=[];
      let total=0;
      for(const ref of sources){
        if(ref.profileId!==ctx.profileId)throw new Error('POLICY_DENIED');
        const row=await this.db.normalRecords.get([ctx.profileId,ref.id]);
        if(!row||row.value.metadata.revision!==ref.revision||row.value.metadata.policy.version!==ref.policyVersion)throw new Error('POLICY_DENIED');
        const meta=row.value.metadata,effective=await currentLineage(this.db,meta);
        if(!effective||effective.storage!=='NORMAL'||effective.egress!=='APPROVED_CLOUD'||meta.policy.egress!=='APPROVED_CLOUD'||
          !this.authority.allows(ctx,meta,'read',effective))throw new Error('POLICY_DENIED');
        const record=normalRecord.parse(row.value);
        if(!validateSourceLocator(record,ref))throw new Error('POLICY_DENIED');
        const normalized=normalizedSourceText(record,ref);
        if(normalized===null)throw new Error('POLICY_DENIED');
        const text=ref.offsets?normalized.slice(ref.offsets.start,ref.offsets.end):normalized;
        total+=new TextEncoder().encode(text).length;
        if(total>256*1024)throw new Error('QUOTA');
        if(!records.some(r=>matchesSource(r.source,ref)))records.push({source:ref,text});
      }
      this.assertCurrent(ctx);
      if(!this.authority.allowsCloudScope?.(ctx,sources,publicQuery))throw new Error('POLICY_DENIED');
      return records;
    }));
  }
  async assertEpoch(ctx: OperationContext): Promise<void> {
    this.assertCurrent(ctx);
    if (await readEpoch(this.db) !== ctx.policyEpoch) throw new Error('STALE_OPERATION');
    this.assertCurrent(ctx);
  }
  async fenceDelete(ctx: OperationContext, id: string, expected: number): Promise<ReceiptRow> {
    identity.parse(id); revision.parse(expected);
    const digest = await digestBytes(new TextEncoder().encode(JSON.stringify(['delete',id,expected])));
    this.assertCurrent(ctx);
    const result=await withWriter(ctx.profileId,ctx.signal,()=>this.db.transaction('rw',[
      this.db.normalRecords,this.db.settings,this.db.dirty,this.db.receipts,this.db.mutationJournal,this.db.revisions,this.db.outbox,this.db.datasetManifest
    ],async()=>{
      const current=await readEpoch(this.db);
      if(current!==ctx.policyEpoch)throw new Error('STALE_OPERATION');
      const prior=await this.db.receipts.get([ctx.profileId,ctx.operationId]);
      if(prior){
        if(prior.digest!==digest||prior.id!==id)throw new Error('CONFLICT');
        const journal=await this.db.mutationJournal.get([ctx.profileId,ctx.operationId]);
        if(!journal||journal.kind!=='delete'||journal.id!==id||journal.revision!==prior.revision)throw new Error('POLICY_DENIED');
        if(!this.authority.allowsReceipt?.(ctx,prior))throw new Error('POLICY_DENIED');
        this.assertCurrent(ctx);return prior;
      }
      const old=await this.db.normalRecords.get([ctx.profileId,id]);
      if(!old||!await this.allowed(ctx,old.value.metadata,'write'))throw new Error('POLICY_DENIED');
      if(old.value.metadata.revision!==expected)throw new Error('CONFLICT');
      this.assertCurrent(ctx);
      const nextRevision=revision.parse(expected+1);
      const policyEpoch=await bumpEpoch(this.db,current);
      const sequence=await nextSequence(this.db,ctx.profileId);
      const value=normalRecord.parse({...old.value,metadata:{...old.value.metadata,revision:nextRevision,state:'deleted',updatedAt:new Date().toISOString()}});
      await reserveCanonicalBytes(this.db,ctx.profileId,logicalBytes(value)-logicalBytes(old.value),true);
      await fenceSyncOutbox(this.db,ctx.profileId,id,'NORMAL');
      await this.db.datasetManifest.delete([ctx.profileId,id]);
      await this.db.normalRecords.put({...old,value,policyEpoch});
      await this.db.dirty.put({profileId:ctx.profileId,id,revision:nextRevision,sequence,policyEpoch});
      const backupTier=portableDeletionTier(old.value.metadata);
      await this.db.mutationJournal.add({profileId:ctx.profileId,operationId:ctx.operationId,id,state:'FENCED',kind:'delete',revision:nextRevision,...(backupTier===undefined?{}:{backupTier})});
      const receipt={profileId:ctx.profileId,operationId:ctx.operationId,id,revision:nextRevision,policyEpoch,digest};
      await this.db.receipts.add(receipt);
      this.assertCurrent(ctx);
      return receipt;
    }));
    if(result.policyEpoch!==ctx.policyEpoch)notifyPolicyEpoch();
    return result;
  }
  async changeNormalPolicy(ctx:OperationContext,id:string,expected:number,expectedPolicyVersion:number,
    next:Pick<Policy,'egress'|'sync'>,confirmed:boolean):Promise<ReceiptRow>{
    if(confirmed!==true||ctx.purpose!=='mutate'||!this.authority.allowsPolicyChange)throw new Error('POLICY_DENIED');
    identity.parse(id);revision.parse(expected);revision.parse(expectedPolicyVersion);
    const target=policy.parse({storage:'NORMAL',egress:next.egress,sync:next.sync,version:revision.parse(expectedPolicyVersion+1)});
    const old=await this.read(ctx,id);
    if(!old||old.metadata.revision!==expected||old.metadata.policy.version!==expectedPolicyVersion)throw new Error('CONFLICT');
    if(old.metadata.policy.egress===target.egress&&old.metadata.policy.sync===target.sync)throw new Error('INVALID_INPUT');
    return this.saveInternal(ctx,{...old,metadata:{...old.metadata,policy:target,revision:revision.parse(expected+1),
      updatedAt:new Date().toISOString()}},expected,undefined,undefined,undefined,true);
  }
  async save(ctx: OperationContext, input: unknown, expected: number | null, reviewed?:Readonly<{id:string;factIndex:number}>,attachment?:Readonly<{id:string;checksum:string}>,parsedOriginalHash?:string): Promise<ReceiptRow> {
    return this.saveInternal(ctx,input,expected,reviewed,attachment,parsedOriginalHash,false);
  }
  async saveResult(ctx:OperationContext,input:unknown,expected:number|null,guard:ResultCommitGuard):Promise<ReceiptRow>{
    const receipt=await this.saveInternal(ctx,input,expected,undefined,undefined,undefined,false,guard);
    guard.markCommitted(receipt);return receipt;
  }
  async saveWithSync(ctx:OperationContext,input:unknown,expected:number|null,prepared:PreparedSync,policyEdit=false):Promise<ReceiptRow>{
    if(!this.authority.allowsSync)throw new Error('POLICY_DENIED');
    return this.saveInternal(ctx,input,expected,undefined,undefined,undefined,policyEdit,undefined,prepared);
  }
  private async saveInternal(ctx:OperationContext,input:unknown,expected:number|null,reviewed:Readonly<{id:string;factIndex:number}>|undefined,
    attachment:Readonly<{id:string;checksum:string}>|undefined,parsedOriginalHash:string|undefined,policyEdit:boolean,resultGuard?:ResultCommitGuard,preparedSync?:PreparedSync):Promise<ReceiptRow>{
    // Zod's unknown payload field retains references; snapshot before the first asynchronous digest.
    let value = normalRecord.parse(structuredClone(normalRecord.parse(input)));
    reviewed=reviewed?Object.freeze({...reviewed}):undefined;
    attachment=attachment?Object.freeze({...attachment}):undefined;
    let meta = value.metadata;
    if (meta.profileId !== ctx.profileId || meta.state !== 'active' || meta.revision !== (expected === null ? 1 : revision.parse(expected + 1))) throw new Error('INVALID_INPUT');
    if (expected !== null) revision.parse(expected);
    const digest = await digestBytes(new TextEncoder().encode(JSON.stringify(parsedOriginalHash===undefined?[expected,value,reviewed??null,attachment??null]:[expected,value,reviewed??null,attachment??null,parsedOriginalHash])));
    this.assertCurrent(ctx);
    const result=await withWriter(ctx.profileId,ctx.signal,() => this.db.transaction('rw',[
      this.db.normalRecords,this.db.settings,this.db.revisions,this.db.receipts,this.db.reverseLineage,this.db.dirty,this.db.mutationJournal,this.db.drafts,this.db.proposals,this.db.localSummaries,this.db.normalVectors,this.db.blobManifest,this.db.outbox,this.db.datasetManifest,this.db.budgets
    ],async () => {
      this.assertCurrent(ctx);
      const current = await readEpoch(this.db);
      if (current !== ctx.policyEpoch) throw new Error('STALE_OPERATION');
      const old = await this.db.normalRecords.get([ctx.profileId,meta.id]);
      let automaticTightening=false;
      if(old&&!policyEdit&&!preparedSync?.supersedes&&(JSON.stringify(old.value.payload)!==JSON.stringify(value.payload)||
        JSON.stringify(old.value.metadata.lineage)!==JSON.stringify(meta.lineage))){
        const previous=old.value.metadata.policy;
        const reset=privateOnContentChange(previous);
        if(JSON.stringify(reset)!==JSON.stringify(previous)){
          // The only implicit policy change is tightening when new content is written.
          if(JSON.stringify(meta.policy)!==JSON.stringify(previous)&&JSON.stringify(meta.policy)!==JSON.stringify(reset))
            throw new Error('POLICY_DENIED');
          value=normalRecord.parse({...value,metadata:{...meta,policy:reset}});meta=value.metadata;automaticTightening=true;
        }
      }
      if(preparedSync?.supersedes&&(!old||policyEdit||!this.authority.allowsSync?.(ctx,value,preparedSync)||
        old.value.metadata.policy.egress!=='CIPHERTEXT_ONLY'||old.value.metadata.policy.sync!=='CIPHERTEXT_OPT_IN'||
        JSON.stringify(old.value.metadata.policy)!==JSON.stringify(meta.policy)||meta.lineage.length||
        old.value.metadata.lineage.length||!['note','chat'].includes(meta.kind)))throw new Error('POLICY_DENIED');
      if (!await this.allowed(ctx,meta,'write') || (old && !await this.allowed(ctx,old.value.metadata,'write'))) throw new Error('POLICY_DENIED');
      const prior = await this.db.receipts.get([ctx.profileId,ctx.operationId]);
      if (prior) { if (prior.digest !== digest || prior.id !== meta.id || old?.value.metadata.revision !== prior.revision) throw new Error('CONFLICT'); this.assertCurrent(ctx); return prior; }
      let accepted:ProposalRow|undefined;
      if(reviewed){
        identity.parse(reviewed.id);
        if(expected!==null||meta.kind!=='fact'||!Number.isInteger(reviewed.factIndex))throw new Error('INVALID_INPUT');
        const row=await this.db.proposals.get([ctx.profileId,reviewed.id]);
        if(!row)throw new Error('POLICY_DENIED');
        const proposal=proposalSchema.parse(row.value);
        if(proposal.status!=='pending'||!proposal.proposed.facts[reviewed.factIndex]||meta.id!==proposal.id||
          meta.lineage.length!==1||!meta.lineage.some(ref=>matchesSource(ref,proposal.source))||
          proposal.expectedRevision!==proposal.source.revision)throw new Error('STALE_OPERATION');
        accepted={...row,value:reviewProposal(proposal,row.revision,Date.now(),'accepted')};
      }
      if (!old && await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,meta.id]).filter(j => j.kind === 'delete' || j.kind === 'transition').first()) throw new Error('POLICY_DENIED');
      if ((old?.value.metadata.revision ?? null) !== expected) throw new Error('CONFLICT');
      let linked:BlobManifest|undefined;
      if(meta.kind==='document'){
        const fields=documentFields.parse(value.payload.fields);
        const before=old?.value.metadata.kind==='document'?documentFields.parse(old.value.payload.fields):null;
        if(parsedOriginalHash!==undefined){
          if(attachment||!before||before.attachmentIds.length!==1||!fields.parser||
            old?.value.payload.hash!==parsedOriginalHash||value.payload.hash!==parsedOriginalHash||
            JSON.stringify(before.attachmentIds)!==JSON.stringify(fields.attachmentIds)||old?.value.payload.mime!==value.payload.mime)throw new Error('POLICY_DENIED');
          const original=await this.db.blobManifest.get([ctx.profileId,before.attachmentIds[0]!]);
          if(!original||original.state!=='COMMITTED'||original.partition!=='NORMAL'||original.recordId!==meta.id||original.checksum!==parsedOriginalHash)throw new Error('POLICY_DENIED');
        }else if(before&&(JSON.stringify(before.parser)!==JSON.stringify(fields.parser)||(before.parser&&before.text!==fields.text))){
          throw new Error('POLICY_DENIED');
        }
        if(attachment){
          if(expected===null||!before||before.attachmentIds.length||before.parser||old?.value.payload.hash!==null||
            fields.attachmentIds.length!==1||fields.attachmentIds[0]!==attachment.id||fields.parser||
            value.payload.hash!==attachment.checksum||!value.payload.mime)throw new Error('INVALID_INPUT');
          const manifest=await this.db.blobManifest.get([ctx.profileId,attachment.id]);
          const journal=await this.db.mutationJournal.get([ctx.profileId,attachment.id]);
          if(!manifest||manifest.partition!=='NORMAL'||manifest.state!=='STAGED'||manifest.recordId!==meta.id||
            manifest.revision!==expected||manifest.checksum!==attachment.checksum||!journal||journal.kind!=='blob'||journal.state!=='STAGED')throw new Error('STALE_OPERATION');
          linked={...manifest,revision:meta.revision,state:'COMMITTED'};
          await this.db.mutationJournal.put({...journal,state:'COMMITTED'});
        }else if(before){
          if(JSON.stringify(before.attachmentIds)!==JSON.stringify(fields.attachmentIds)||old?.value.payload.hash!==value.payload.hash||
            old?.value.payload.mime!==value.payload.mime)throw new Error('POLICY_DENIED');
        }else if(fields.attachmentIds.length||fields.parser||value.payload.hash!==null)throw new Error('POLICY_DENIED');
      }else if(attachment||parsedOriginalHash!==undefined)throw new Error('INVALID_INPUT');
      // Normal permission-only edits reuse the canonical revision/epoch/dirty journal transaction.
      // Vault storage transitions remain exclusively Group 06's encrypted path.
      if(old&&JSON.stringify(old.value.metadata.policy)!==JSON.stringify(meta.policy)){
        const before=old.value.metadata;
        if(!automaticTightening&&(!policyEdit||ctx.purpose!=='mutate'||meta.policy.storage!=='NORMAL'||before.policy.storage!=='NORMAL'||
          meta.policy.version!==before.policy.version+1||JSON.stringify(old.value.payload)!==JSON.stringify(value.payload)||
          JSON.stringify(before.lineage)!==JSON.stringify(meta.lineage)||before.origin!==meta.origin||
          !this.authority.allowsPolicyChange?.(ctx,before,meta)))throw new Error('POLICY_DENIED');
      }else if(policyEdit)throw new Error('POLICY_DENIED');
      if (old && (old.value.metadata.kind !== meta.kind || old.value.metadata.createdAt !== meta.createdAt)) throw new Error('INVALID_INPUT');
      if(old&&(old.value.metadata.origin==='derived'&&meta.origin!=='derived'||
        old.value.metadata.lineage.some(ref=>!meta.lineage.some(candidate=>matchesSource(ref,candidate)))))throw new Error('POLICY_DENIED');
      this.assertCurrent(ctx);
      if (!old && await this.db.normalRecords.where('profileId').equals(ctx.profileId).count() >= 10000) throw new Error('STORAGE_FULL');
      if (old && await this.db.revisions.where('[profileId+id]').equals([ctx.profileId,meta.id]).count() >= 64) throw new Error('STORAGE_FULL');
      await reserveCanonicalBytes(this.db,ctx.profileId,2*logicalBytes(value)-(old?logicalBytes(old.value):0));
      if(resultGuard&&!await resultGuard.claim(this.db,ctx,meta))throw new Error('POLICY_DENIED');
      const policyEpoch = await bumpEpoch(this.db,current);
      const sequence = await nextSequence(this.db,ctx.profileId);
      if(old)await this.db.datasetManifest.delete([ctx.profileId,meta.id]);
      await this.db.normalRecords.put({profileId:ctx.profileId,id:meta.id,value,policyEpoch});
      await this.db.revisions.add({profileId:ctx.profileId,id:meta.id,revision:meta.revision,value});
      await this.db.reverseLineage.where('[profileId+targetId]').equals([ctx.profileId,meta.id]).delete();
      for (const source of meta.lineage) await this.db.reverseLineage.put({profileId:ctx.profileId,sourceId:source.id,sourceRevision:source.revision,targetId:meta.id});
      await this.db.dirty.put({profileId:ctx.profileId,id:meta.id,revision:meta.revision,sequence,policyEpoch});
      if (old) {
        if(meta.kind==='chat')await this.db.drafts.where('[profileId+recordId]').equals([ctx.profileId,meta.id]).delete();
        await this.db.localSummaries.where('[profileId+recordId]').equals([ctx.profileId,meta.id]).delete();
        await this.db.normalVectors.where('[profileId+recordId]').equals([ctx.profileId,meta.id]).delete();
      }
      if(accepted)await this.db.proposals.put(accepted);
      if(linked)await this.db.blobManifest.put(linked);
      if (old) await this.db.mutationJournal.add({profileId:ctx.profileId,operationId:ctx.operationId,id:meta.id,state:'FENCED',kind:'edit',revision:meta.revision});
      const receipt = {profileId:ctx.profileId,operationId:ctx.operationId,digest,id:meta.id,revision:meta.revision,policyEpoch};
      if(old&&policyEdit&&old.value.metadata.policy.sync==='CIPHERTEXT_OPT_IN'&&meta.policy.sync==='NEVER')
        await fenceSyncOutbox(this.db,ctx.profileId,meta.id,'NORMAL');
      if(preparedSync){
        if(!this.authority.allowsSync?.(ctx,value,preparedSync))throw new Error('POLICY_DENIED');
        await stageOutbox(this.db,ctx.profileId,preparedSync,value,policyEpoch,ctx.signal);
      }
      await this.db.receipts.add(receipt);
      if(resultGuard&&!resultGuard.current(ctx))throw new Error('STALE_OPERATION');
      this.assertCurrent(ctx);
      return receipt;
    }));
    if(result.policyEpoch!==ctx.policyEpoch)notifyPolicyEpoch();
    return result;
  }
}
