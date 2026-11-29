import {readPortableTombstone} from './backup-tombstones';
import type {KnowledgeDb} from './db';
import {DEVICE_ONLY} from './db';
import {identity,revision} from '../contracts/domain';
import type {OperationContext} from '../contracts/runtime';
import type {EffectAdapter,EffectRequest,ScopedEffect} from '../policy/scoped-effect';
import {canonicalEffect} from '../policy/scoped-effect';
import type {BackupAuthority} from './backup-snapshot';
import {snapshotNormalBackup} from './backup-snapshot';
import {snapshotVaultBackup} from './vault-backup';
import type {VaultSession} from '../crypto/vault-session';
import {digestBytes,readEpoch} from './transactions';
import {MAX_BACKUP_BYTES} from './backup-format';

type ExportEffect=Extract<ScopedEffect,{purpose:'backup-export'}>;
type Proof={ctx:OperationContext;effect:ExportEffect;blob:Blob;authority:BackupAuthority;
 tier:'NORMAL'|'VAULT';revisions:ReadonlyMap<string,number>;delivered:boolean};
const maxSelected=1000;
export type BackupSelection=Readonly<{id:string;revision:number}>;
export function backupRevisions(selection:readonly BackupSelection[]):ReadonlyMap<string,number>{
 if(!selection.length||selection.length>maxSelected)throw new Error('POLICY_DENIED');
 const result=new Map<string,number>();
 for(const item of selection){
  const id=identity.parse(item.id),rev=revision.parse(item.revision);
  if(result.has(id))throw new Error('INVALID_INPUT');
  result.set(id,rev);
 }
 return result;
}
/** Exact artifact admission. Blob remains in memory; broker carries only its opaque identity, size and digest.
 * The only minting path constructs the encrypted artifact from canonical storage. */
export class BackupExports{
 #proof:Proof|null=null;
 constructor(private readonly db:KnowledgeDb){}
 clear(){this.#proof=null;}
 async prepare(ctx:OperationContext,selection:readonly BackupSelection[],password:string,authority:BackupAuthority,
  options:{tier:'NORMAL';namespace:string;includeHistory?:boolean}|{tier:'VAULT';session:VaultSession;includeSecrets:boolean;includeHistory:boolean}){
  if(this.#proof||ctx.purpose!=='export')throw new Error('POLICY_DENIED');
  const revisions=backupRevisions(selection),ids=[...revisions.keys()];
  for(const [id,expected] of revisions){
   const row=options.tier==='NORMAL'?await this.db.normalRecords.get([ctx.profileId,id]):await this.db.vaultEnvelopes.get([ctx.profileId,id]);
   if((row?('value' in row?row.value.metadata.revision:row.revision):(await readPortableTombstone(this.db,ctx.profileId,id,options.tier))?.revision)!==expected)throw new Error('CONFLICT');
  }
  const blob=options.tier==='NORMAL'?await snapshotNormalBackup(this.db,ctx,ids,options.namespace,password,authority,options.includeHistory??false):
   await snapshotVaultBackup(this.db,ctx,options.session,ids,password,authority,options.includeSecrets,options.includeHistory);
  if(blob.size<1||blob.size>MAX_BACKUP_BYTES||ctx.signal.aborted||!authority.current(ctx))throw new Error('POLICY_DENIED');
  const bytes=new Uint8Array(await blob.arrayBuffer());
  try{
   const effect:ExportEffect={purpose:'backup-export',artifactId:crypto.randomUUID(),digest:await digestBytes(bytes),byteLength:blob.size};
   const proof:Proof={ctx,effect,blob,authority,tier:options.tier,revisions,delivered:false};
   if(!await this.current(proof))throw new Error('STALE_OPERATION');
   this.#proof=proof;return Object.freeze({...effect});
  }finally{bytes.fill(0);}
 }
 private async current(proof:Proof){
  const {ctx,authority}=proof;
  if(ctx.signal.aborted||performance.now()>=ctx.deadline||!authority.current(ctx)||
   authority.scope(ctx).strict!=='ONLINE_ALLOWED'||!authority.scope(ctx).humanConfirmed||
   await readEpoch(this.db)!==ctx.policyEpoch||(await this.db.settings.get(DEVICE_ONLY))?.value!==false)return false;
  for(const [id,revision] of proof.revisions){
   const row=proof.tier==='NORMAL'?await this.db.normalRecords.get([ctx.profileId,id]):await this.db.vaultEnvelopes.get([ctx.profileId,id]);
   if((row?('value' in row?row.value.metadata.revision:row.revision):(await readPortableTombstone(this.db,ctx.profileId,id,proof.tier))?.revision)!==revision||
    await this.db.mutationJournal.where('[profileId+id]').equals([ctx.profileId,id]).filter(j=>j.state!=='CLEANED').first())return false;
  }
  return authority.current(ctx)&&!ctx.signal.aborted;
 }
 async verify(request:EffectRequest,effect:ScopedEffect){
  const proof=this.#proof;
  return !!proof&&proof.ctx===request.context&&effect.purpose==='backup-export'&&
   canonicalEffect(effect)===canonicalEffect(proof.effect)&&request.binding.sources.length===0&&await this.current(proof);
 }
 adapter():EffectAdapter{
  return {purpose:'backup-export',maxBytes:4096,begin:async(effect,signal)=>{
   const proof=this.#proof;
   if(!proof||proof.delivered||signal.aborted||effect.purpose!=='backup-export'||
    canonicalEffect(effect)!==canonicalEffect(proof.effect)||!proof.authority.current(proof.ctx))throw new Error('POLICY_DENIED');
   // Broker verified the exact immutable Blob under the admission lock immediately before begin.
   const url=URL.createObjectURL(proof.blob),anchor=document.createElement('a');
   try{
    anchor.href=url;anchor.download='vaultlens-encrypted-backup.vlbak';anchor.rel='noopener';
    anchor.style.display='none';
    if(signal.aborted||proof.ctx.signal.aborted)throw new Error('CANCELLED');
    document.body?.appendChild(anchor);
    proof.delivered=true;anchor.click();
    return {status:'complete',receipt:effect.artifactId};
   }finally{anchor.remove();setTimeout(()=>URL.revokeObjectURL(url),10_000);}
  }};
 }
}
