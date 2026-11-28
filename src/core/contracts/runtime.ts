import { z } from 'zod';
import { identity, epoch, revision } from './domain';
import { safeError } from './errors';

export const CHAT_PROMPT_LIMIT = 4000;
export const CHAT_DRAFT_LIMIT = 32768;
export const CHAT_RESPONSE_BYTES = 49152;

/** Streaming is provisional; retain only complete chunks within the shared UTF-8 response budget. */
export function appendChatPreview(previous:string,chunk:string):string {
 const next=previous+chunk;
 return next.length<=CHAT_RESPONSE_BYTES&&new TextEncoder().encode(next).byteLength<=CHAT_RESPONSE_BYTES?next:previous;
}

const snapshotSchema = z.object({
  operationId: identity, profileId: identity, policyEpoch: epoch,
  configVersion: revision, capabilityVersion: revision,
  purpose: z.enum(['capture','retrieve','infer','mutate','sync','probe','export']),
}).strict();

export type OperationSnapshot = Readonly<z.infer<typeof snapshotSchema>>;
export type OperationContext = Readonly<OperationSnapshot & { deadline: number; signal: AbortSignal }>;
export const observedSource = z.enum(['ON_DEVICE','IN_CLOUD','UNKNOWN']);
export const requestedMode = z.enum(['ONLY_ON_DEVICE','ONLY_IN_CLOUD','PREFER_ON_DEVICE','PREFER_IN_CLOUD']);
export const executionOutcome = z.discriminatedUnion('status', [
  z.object({ status: z.literal('success'), requestedMode, observedSource, configVersion: revision }).strict(),
  z.object({ status: z.literal('failure'), requestedMode, observedSource, configVersion: revision, error: safeError }).strict(),
]);
export type ExecutionOutcome = z.infer<typeof executionOutcome>;
export function createOperation(snapshot: unknown, durationMs: number, signal: AbortSignal): OperationContext {
  if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > 120_000) throw new Error('Invalid duration');
  return Object.freeze({ ...snapshotSchema.parse(snapshot), deadline: performance.now() + durationMs, signal });
}
export function isCurrent(ctx: OperationContext, snapshot: OperationSnapshot): boolean {
  return !ctx.signal.aborted && performance.now() < ctx.deadline &&
    ctx.operationId === snapshot.operationId && ctx.profileId === snapshot.profileId &&
    ctx.policyEpoch === snapshot.policyEpoch && ctx.configVersion === snapshot.configVersion &&
    ctx.capabilityVersion === snapshot.capabilityVersion && ctx.purpose === snapshot.purpose;
}
export function remainingMs(ctx: OperationContext): number {
  return Math.max(0, Math.floor(ctx.deadline - performance.now()));
}
