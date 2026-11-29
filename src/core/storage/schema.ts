import { z } from 'zod';
import { boundResponseBlocksSchema } from '../contracts/response-blocks';
import { boundedData } from '../contracts/worker-wire';
import { dateOnly, instant, record, epoch, identity, source, matchesSource } from '../contracts/domain';

import {CHAT_DRAFT_LIMIT,CHAT_RESPONSE_BYTES} from '../contracts/runtime';
export {CHAT_PROMPT_LIMIT,CHAT_DRAFT_LIMIT,CHAT_RESPONSE_BYTES} from '../contracts/runtime';

const text = z.string().max(131072);
const short = z.string().max(256);
// Retain the existing read allowance for persisted response annotations.
const storedResponseBytes = CHAT_RESPONSE_BYTES + 128;
const money = z.object({ minor: z.number().int().safe(), currency: z.string().regex(/^[A-Z]{3}$/) }).strict();
export const turnSchema = z.object({
 id:identity,parentId:identity.nullable(),branchId:identity,role:z.enum(['user','assistant']),
 text:z.string().min(1).max(storedResponseBytes),status:z.literal('complete'),evidence:z.array(source).max(32),
 blocks:boundResponseBlocksSchema.optional(),
}).strict().superRefine((t,ctx)=>{
 const limitOk=t.role==='user'?t.text.length<=CHAT_DRAFT_LIMIT:new TextEncoder().encode(t.text).length<=storedResponseBytes;
 if(!limitOk){ctx.addIssue({code:'custom',message:'Turn exceeds storage limit'});return;}
 if(t.role==='user'&&t.blocks!==undefined){
  ctx.addIssue({code:'custom',path:['blocks'],message:'User turns cannot contain response blocks'});
  return;
 }
 if(t.blocks){
  for(const block of t.blocks){
   const refs=block.kind==='reference-preview'?[block.source,...block.sources]:block.sources;
   if(refs.some(ref=>!t.evidence.some(ev=>matchesSource(ref,ev)))){
    ctx.addIssue({code:'custom',path:['blocks'],message:'Response block source must appear in turn evidence'});
    return;
   }
  }
 }
});
export type Turn = z.infer<typeof turnSchema>;

/** A fork does not consume the tip of its parent branch. */
export function threadBranchTips(turns: readonly Turn[]): Turn[] {
  const tips = new Map<string, Turn>();
  for (const turn of turns) tips.set(turn.branchId, turn);
  return [...tips.values()];
}
export const threadSchema = z.object({text:z.string().max(131072),turns:z.array(turnSchema).max(256)}).strict()
 .superRefine((v,ctx)=>{
   if (v.text !== v.turns.map(t=>t.text).join('\n')) {
     ctx.addIssue({code:'custom',path:['text'],message:'Thread text must match completed turns'});
   }
   const ids = new Map<string, Turn>();
   const branchTips = new Map<string, string>();
   for (const t of v.turns) {
     const parent = t.parentId === null ? undefined : ids.get(t.parentId);
     const tip = branchTips.get(t.branchId);
     if (ids.has(t.id) || (t.parentId !== null && !parent) ||
         (tip !== undefined && tip !== t.parentId) ||
         (tip === undefined && parent?.branchId === t.branchId) ||
         (t.role === 'assistant' && parent?.role !== 'user')) {
       ctx.addIssue({code:'custom',message:'Invalid thread graph'});
     }
     ids.set(t.id,t);
     branchTips.set(t.branchId,t.id);
   }
 });

export const pageLocator=z.object({page:z.number().int().min(1).max(100),start:epoch,end:epoch}).strict().refine(v=>v.start<=v.end);
export const documentFields=z.object({text,attachmentIds:z.array(identity).max(10),
 parser:z.object({version:z.number().int().positive().safe(),pages:z.array(pageLocator).max(100),
  partial:z.boolean(),originalPages:z.number().int().min(1).max(100000)}).strict().optional(),
}).strict().superRefine((v,ctx)=>{
 if(!v.parser)return;
 const normalized=v.text.normalize('NFC').replace(/\r\n?/g,'\n');
 let previousEnd=0,previousPage=0;
 for(const page of v.parser.pages){
  if(page.page<=previousPage||page.start<previousEnd||page.end>normalized.length||page.page>v.parser.originalPages)ctx.addIssue({code:'custom',message:'Invalid page map'});
  previousEnd=page.end;previousPage=page.page;
 }
 if(!v.parser.partial&&v.parser.pages.length!==v.parser.originalPages)ctx.addIssue({code:'custom',message:'Incomplete page coverage'});
});
const fields = {
  note: z.object({ text }).strict(),
  fact: z.object({ text, subject: short, predicate: short, value: text }).strict(),
  contact: z.object({ text, name: short, email: short.optional(), phone: short.optional() }).strict(),
  event: z.object({ text, date: dateOnly, end: dateOnly.optional() }).strict(),
  task: z.object({ text, done: z.boolean(), due: dateOnly.optional() }).strict(),
  receipt: z.object({ text, vendor: short, total: money, date: dateOnly.optional() }).strict(),
  project: z.object({ text, status: short }).strict(),
  document: documentFields,
  dataset: z.object({ text, attachmentId: identity, rows: z.number().int().min(0).max(100000) }).strict(),
  chat: threadSchema,
} as const;
const payload = z.object({ title: short, tags: z.array(z.string().max(64)).max(32), capturedAt: instant,
  mime: z.string().max(128).nullable(), hash: z.string().regex(/^[a-f0-9]{64}$/).nullable(), fields: z.unknown().refine(v=>boundedData(v),'Invalid plain data') }).strict();
export const normalRecord = z.object({ metadata: record, payload }).strict().superRefine((v, ctx) => {
  const reject = () => ctx.addIssue({code:'custom', message:'Invalid Normal record'});
  if (v.metadata.policy.storage !== 'NORMAL' || v.metadata.kind === 'secret') { reject(); return; }
  if (!fields[v.metadata.kind].safeParse(v.payload.fields).success) { reject(); return; }
  if (v.metadata.kind === 'chat') {
    const thread = threadSchema.parse(v.payload.fields);
    for (const turn of thread.turns) for (const evidence of turn.evidence) {
      if (!v.metadata.lineage.some(s=>matchesSource(evidence,s))) reject();
    }
  }
  if (new TextEncoder().encode(JSON.stringify(v.payload)).length > 256 * 1024) reject();
});
export type NormalRecord = z.infer<typeof normalRecord>;
export const storedRecord = z.object({ profileId: identity, id: identity, value: normalRecord, policyEpoch: epoch }).strict()
  .refine(v => v.profileId === v.value.metadata.profileId && v.id === v.value.metadata.id);
export type StoredRecord = z.infer<typeof storedRecord>;

export interface RevisionRow { profileId: string; id: string; revision: number; value: NormalRecord }
export interface DirtyRow { profileId: string; id: string; revision: number; sequence: number; policyEpoch: number }
export interface ReceiptRow { profileId: string; operationId: string; digest: string; id: string; revision: number; policyEpoch: number }
export interface LineageRow { profileId: string; sourceId: string; sourceRevision: number; targetId: string }
export interface JournalRow { profileId: string; operationId: string; id: string; state: 'FENCED'|'STAGED'|'COMMITTED'|'CLEANED'; kind: 'delete'|'edit'|'transition'|'blob'; revision: number; backupTier?:'NORMAL'|'VAULT' }
export interface SettingRow { key: string; value: number | boolean | string }
export interface ScopedRow { profileId: string; id: string }
export interface ChunkRow extends ScopedRow { recordId: string; revision: number; parserVersion: number; text: string; start: number; end: number; page?: number }
export interface BlobManifest extends ScopedRow { recordId: string; revision: number; backend: 'idb'|'opfs'; bytes: number; checksum: string; state: 'STAGED'|'COMMITTED'|'DAMAGED'; partition: 'NORMAL'|'VAULT' }
export interface BlobChunk { profileId: string; id: string; offset: number; bytes: Uint8Array }
export interface JobRow extends ScopedRow { recordId: string; revision: number; policyEpoch: number; stage: string; attempts: number; leaseUntil: number; claim: string }
export interface VaultEnvelope extends ScopedRow { revision: number; envelopeVersion: number; ciphertext: Uint8Array }

export interface DraftRow extends ScopedRow { kind?:'message'|'cloud-review'; recordId:string; revision:number; policyEpoch:number; text:string; updatedAt:string }
export interface ProposalRow extends ScopedRow { recordId:string; revision:number; policyEpoch:number; value:unknown }
export interface SummaryRow extends ScopedRow { recordId:string; revision:number; policyEpoch:number; value:unknown }
export interface IndexDocument extends ScopedRow { revision:number; policyVersion:number; sequence:number; indexVersion:number; chunks:number }

export interface IndexGeneration extends ScopedRow { generation:string; scopeHash:string; policyEpoch:number; rows:number; state:'STAGED'|'ACTIVE'|'RETIRED'; version:number }

export interface VectorRow extends ScopedRow {recordId:string;revision:number;policyVersion:number;policyEpoch:number;modelVersion:string;vector:number[]}

export interface AuditRow extends ScopedRow {category:string;outcome:'approved'|'denied'|'cancelled'|'failed';timestamp:number;policyEpoch:number;reason:'CONSENT'|'POLICY_DENIED'|'CANCELLED'|'INTERNAL'}
