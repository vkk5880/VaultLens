import {permits} from './classification';
import type {PolicyOperation,PolicyScope} from './classification';
import {safeHttps} from './payload';

type TransferOperation=Extract<PolicyOperation,'file-export'|'clipboard'|'share'|'external-navigation'|'ciphertext-backup'|'ciphertext-sync'>;
export type TransferRequest=Readonly<{operation:TransferOperation;policy:unknown;secret:boolean;
 scope:PolicyScope;destination?:string;encrypted:boolean}>;

/** Host must recheck canonical policy at initiation; this guard never initiates a transfer. */
export function allowsTransfer(request:TransferRequest):boolean{
 if(!['file-export','clipboard','share','external-navigation','ciphertext-backup','ciphertext-sync'].includes(request.operation))return false;
 if(request.operation==='external-navigation'&&(!request.destination||!safeHttps(request.destination)))return false;
 if((request.operation==='ciphertext-backup'||request.operation==='ciphertext-sync')&&request.encrypted!==true)return false;
 const scope={...request.scope,ciphertextVerified:request.encrypted===true&&request.scope.ciphertextVerified===true};
 return permits(request.policy,request.secret,request.operation,scope);
}
