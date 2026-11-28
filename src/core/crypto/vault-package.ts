import {z} from 'zod';
import {identity,record,revision,instant} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import {cloudIntentSchema} from '../knowledge/cloud-drafts';
import {normalRecord,documentFields,threadSchema} from '../storage/schema';
import {openEnvelope,MAX_ENVELOPE_BYTES} from './envelope';
import type {VaultCipher} from './envelope';
import type {EnvelopeIdentity} from './aad';
import type {VaultAccess} from './vault-session';
import {vaultAttachment} from './vault-blob-store';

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
