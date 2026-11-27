import { epoch, identity } from '../contracts/domain';
import type { OperationContext } from '../contracts/runtime';

export type RuntimeFence = Readonly<{
 profileId:string; accountGeneration:number; unlockGeneration:number; runtimeGeneration:number; policyEpoch:number;
}>;
export function validFence(value:RuntimeFence):boolean {
 return identity.safeParse(value.profileId).success&&
 [value.accountGeneration,value.unlockGeneration,value.runtimeGeneration,value.policyEpoch].every(v=>epoch.safeParse(v).success);
}
export function sameFence(a:RuntimeFence,b:RuntimeFence):boolean {
 return validFence(a)&&validFence(b)&&a.profileId===b.profileId&&a.policyEpoch===b.policyEpoch&&
  a.accountGeneration===b.accountGeneration&&a.unlockGeneration===b.unlockGeneration&&a.runtimeGeneration===b.runtimeGeneration;
}
export function advanceGeneration(current:number):number {return epoch.parse(current+1);}
export function activeOperation(ctx:OperationContext,fence:RuntimeFence):boolean {
 return validFence(fence)&&identity.safeParse(ctx.operationId).success&&ctx.profileId===fence.profileId&&
  ctx.policyEpoch===fence.policyEpoch&&!ctx.signal.aborted&&Number.isFinite(ctx.deadline)&&performance.now()<ctx.deadline;
}
