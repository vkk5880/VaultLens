import {z} from 'zod';
import {identity,epoch,revision} from '../contracts/domain';
import {ciphertextEnvelope} from '../crypto/envelope';
import {decodeBytes,encodeBytes,webCrypto} from '../crypto/kdf';

// The broker has a stricter transport limit than Firestore. Never split an operation.
export const MAX_SYNC_WIRE_BYTES=128*1024;
const uid=z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/);
export const syncHeader=z.object({version:z.literal(1),operationId:identity,uid,namespace:identity,
 tier:z.enum(['NORMAL','VAULT']),deviceId:identity,generation:revision,policyEpoch:epoch,
 recordId:identity,localRevision:revision,baseRevision:identity.nullable(),targetRevision:identity,
 tombstone:z.boolean()}).strict();
export type SyncHeader=z.infer<typeof syncHeader>;
const operation=syncHeader.extend({sealed:ciphertextEnvelope}).strict().superRefine((o,ctx)=>{
 const s=o.sealed.identity;
 if(s.purpose!=='sync'||s.namespace!==o.namespace||s.tier!==o.tier||s.id!==o.recordId||
 s.revision!==o.localRevision||o.targetRevision===o.baseRevision)
  ctx.addIssue({code:'custom',message:'Invalid sync binding'});
});
export type SyncOperation=z.infer<typeof operation>;
export function canonicalOperation(input:unknown):string{
 const value=operation.parse(input);
 decodeBytes(value.sealed.iv,12,12);
 decodeBytes(value.sealed.ciphertext,16,MAX_SYNC_WIRE_BYTES);
 const wire=JSON.stringify(value);
 if(new TextEncoder().encode(wire).length>MAX_SYNC_WIRE_BYTES)throw new Error('QUOTA');
 return wire;
}
export function parseOperation(wire:string):SyncOperation{
 if(typeof wire!=='string'||wire.length>MAX_SYNC_WIRE_BYTES)throw new Error('QUOTA');
 const value=operation.parse(JSON.parse(wire));
 if(canonicalOperation(value)!==wire)throw new Error('INVALID_INPUT');
 return value;
}
export async function operationDigest(wire:string):Promise<string>{
 const operation=parseOperation(wire);
 // Local policy epoch is not remote identity or remotely reconstructible.
 const digest=await webCrypto().subtle.digest('SHA-256',new TextEncoder().encode(canonicalOperation({...operation,policyEpoch:0})));
 return Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
}
export function brokerEnvelope(wire:string):string{
 parseOperation(wire);
 const value=encodeBytes(new TextEncoder().encode(wire)).replace(/-/g,'+').replace(/_/g,'/');
 return value.padEnd(Math.ceil(value.length/4)*4,'=');
}
export function parseBrokerEnvelope(value:string):SyncOperation{
 if(value.length>180000||! /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value))throw new Error('INVALID_INPUT');
 const bytes=decodeBytes(value.replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''),1,MAX_SYNC_WIRE_BYTES);
 const wire=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 if(brokerEnvelope(wire)!==value)throw new Error('INVALID_INPUT');
 return parseOperation(wire);
}
