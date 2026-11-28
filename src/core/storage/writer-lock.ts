import { identity } from '../contracts/domain';
export const ADMISSION_LOCK = 'vaultlens:admission';
/** No unlocked fallback. The owner of Group 03 must use the same admission lock. */
export async function withWriter<T>(profileId: string, signal: AbortSignal, work: () => Promise<T>): Promise<T> {
  identity.parse(profileId);
  if (!globalThis.navigator?.locks) throw new Error('STORAGE_UNAVAILABLE');
  if (signal.aborted) throw new Error('CANCELLED');
  return navigator.locks.request(ADMISSION_LOCK, {mode:'exclusive',signal}, () =>
    navigator.locks.request('vaultlens:writer:' + profileId, {mode:'exclusive',signal}, work));
}

export const POLICY_CHANNEL='vaultlens:policy-invalidated';
/** Publish only after a durable writer commits. Notifications never convey authorization. */
export function notifyPolicyEpoch(source?:string):void{
 if(typeof BroadcastChannel!=='function')return;
 let channel:BroadcastChannel|undefined;
 try{channel=new BroadcastChannel(POLICY_CHANNEL);channel.postMessage(source?{type:'invalidate',source}:{type:'invalidate'});}
 catch{/* Every admission still re-reads durable authority. */}
 finally{channel?.close();}
}
