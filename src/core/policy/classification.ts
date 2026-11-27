import { policy } from '../contracts/domain';
import type { Policy } from '../contracts/domain';

export const operations = ['view','reveal','local-read','model-read','index','mutate','cloud-ai','live',
 'ciphertext-sync','ciphertext-backup','file-export','clipboard','share','external-navigation'] as const;
export type PolicyOperation = typeof operations[number];
export type StrictState = 'ONLINE_ALLOWED'|'STRICT_PENDING'|'STRICT_READY';
export type PolicyScope = Readonly<{
 strict: StrictState; vaultUnlocked: boolean; chatLocalOnly: boolean;
 humanConfirmed: boolean; publicReviewed: boolean; capabilityVerified: boolean;
 ciphertextVerified: boolean; ciphertextOptIn: boolean;
}>;
export const defaultPolicy: Readonly<Policy> = Object.freeze({storage:'NORMAL',egress:'NEVER',sync:'NEVER',version:1});
const transfers = new Set<PolicyOperation>(['cloud-ai','live','ciphertext-sync','ciphertext-backup',
 'file-export','clipboard','share','external-navigation']);

export function permits(input: unknown, secret: boolean, operation: PolicyOperation, scope: PolicyScope): boolean {
 const parsed=policy.safeParse(input);
 if(!parsed.success||!operations.includes(operation)||typeof secret!=='boolean')return false;
 const p=parsed.data;
 if(!['ONLINE_ALLOWED','STRICT_PENDING','STRICT_READY'].includes(scope.strict))return false;
 if(secret&&(p.storage!=='VAULT'||p.egress==='APPROVED_CLOUD'||p.sync!=='NEVER'))return false;
 if(transfers.has(operation)&&(scope.strict!=='ONLINE_ALLOWED'||p.egress==='NEVER'||scope.humanConfirmed!==true))return false;
 if(p.storage==='VAULT'&&scope.vaultUnlocked!==true&&operation!=='ciphertext-backup'&&operation!=='ciphertext-sync')return false;
 if(secret){
  if(operation==='ciphertext-backup')return p.egress==='CIPHERTEXT_ONLY'&&scope.ciphertextVerified===true&&
   scope.ciphertextOptIn===true&&scope.capabilityVerified===true;
  return scope.vaultUnlocked===true&&scope.humanConfirmed===true&&(operation==='reveal'||operation==='mutate');
 }
 switch(operation){
  case 'view': case 'local-read': return true;
  case 'reveal': case 'mutate': return scope.humanConfirmed===true;
  case 'model-read': case 'index': return scope.capabilityVerified===true;
  case 'cloud-ai': case 'live':
   return p.storage==='NORMAL'&&p.egress==='APPROVED_CLOUD'&&scope.chatLocalOnly===false&&
    scope.publicReviewed===true&&scope.capabilityVerified===true;
  case 'ciphertext-sync':
   return p.sync==='CIPHERTEXT_OPT_IN'&&scope.ciphertextVerified===true&&scope.ciphertextOptIn===true&&scope.capabilityVerified===true;
  case 'ciphertext-backup':
   return scope.ciphertextVerified===true&&scope.ciphertextOptIn===true&&scope.capabilityVerified===true;
  case 'file-export':
   return p.egress==='APPROVED_CLOUD'||(scope.ciphertextVerified===true&&scope.ciphertextOptIn===true);
  case 'clipboard': case 'share': case 'external-navigation':
   return p.storage==='NORMAL'&&p.egress==='APPROVED_CLOUD';
  default: return false;
 }
}
