import type { OperationContext } from '../contracts/runtime';
import type { Source } from '../contracts/domain';
import { normalRecord } from '../storage/schema';
import {defaultPolicy} from '../policy/classification';
import type { KnowledgeRepository } from './repository';

export interface CaptureInput { kind: string; title: string; tags: string[]; fields: unknown; lineage?: Source[] }
export function captureValue(profileId: string, input: CaptureInput) {
  const now = new Date().toISOString();
  return normalRecord.parse({
    metadata:{schemaVersion:1,id:crypto.randomUUID(),profileId,revision:1,kind:input.kind,
      policy:defaultPolicy,createdAt:now,updatedAt:now,
      state:'active',origin:input.lineage?.length?'derived':'captured',lineage:input.lineage ?? []},
    payload:{title:input.title,tags:input.tags,capturedAt:now,mime:null,hash:null,fields:input.fields},
  });
}
export async function capture(repo: KnowledgeRepository, ctx: OperationContext, input: CaptureInput) {
  return repo.save(ctx,captureValue(ctx.profileId,input),null);
}
