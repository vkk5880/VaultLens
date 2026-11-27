export const MIN_TOMBSTONE_AGE_MS=30*24*60*60*1000;
export interface DeviceAcknowledgement{active:boolean;generation:number;acknowledged:boolean}
/** Called only using authenticated server metadata; unknown or missing device state blocks pruning. */
export function mayPruneTombstone(createdAt:number,now:number,generation:number,
 devices:readonly DeviceAcknowledgement[],completeEnrollmentSnapshot:boolean):boolean{
 if(!completeEnrollmentSnapshot||!Number.isSafeInteger(createdAt)||createdAt<0||!Number.isSafeInteger(now)||
  !Number.isSafeInteger(generation)||generation<1||now-createdAt<MIN_TOMBSTONE_AGE_MS)return false;
 return devices.every(d=>d.active===false||(d.active===true&&d.generation===generation&&d.acknowledged===true));
}
export function requiresFullResync(localGeneration:number,remoteGeneration:number):boolean{
 return !Number.isSafeInteger(localGeneration)||!Number.isSafeInteger(remoteGeneration)||
  localGeneration<1||remoteGeneration<1||localGeneration!==remoteGeneration;
}
