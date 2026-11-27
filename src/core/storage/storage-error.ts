import {failure} from '../contracts/errors';
import type {SafeError} from '../contracts/errors';
/** Translate exceptions at a host/UI boundary without returning storage internals or user content. */
export function storageError(error:unknown):SafeError{
 if(error instanceof DOMException){
  if(error.name==='QuotaExceededError')return failure('STORAGE_FULL');
  if(error.name==='AbortError')return failure('CANCELLED');
 }
 const message=error instanceof Error?error.message:'';
 switch(message){
  case 'STORAGE_FULL':case 'QUOTA':case 'CONFLICT':case 'POLICY_DENIED':case 'STALE_OPERATION':
  case 'INVALID_INPUT':case 'CANCELLED':case 'TIMEOUT':return failure(message);
  default:return failure('INTERNAL');
 }
}
