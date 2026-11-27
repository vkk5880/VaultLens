import type {Auth,User,UserCredential} from 'firebase/auth';
import type {ServiceRegistry} from './service-registry';
import {googleIdentity} from '../core/sync/account-scope';
import type {GoogleIdentity} from '../core/sync/account-scope';
import type {EffectAdapter} from '../core/policy/scoped-effect';

export function selectedGoogleIdentity(user:User|null):GoogleIdentity|null{
  if(!user||user.isAnonymous||!user.providerData.some(p=>p.providerId==='google.com'))return null;
  const result=googleIdentity.safeParse({uid:user.uid,provider:'google.com',anonymous:false});
  return result.success?result.data:null;
}
export type SelectionOutcome={status:'selected';identity:GoogleIdentity}|{status:'cancelled'|'collision'|'unavailable'};
/** Adapter preparation is inert. Registration requires the Group 03 account-auth admission extension and G08 proof.
 * The host must invoke begin synchronously inside its verified account-selection handoff; never from a UI handler.
 */
export async function prepareGoogleSelection(auth:Auth,registry:ServiceRegistry){
  const sdk=await import('firebase/auth');
  const provider=new sdk.GoogleAuthProvider();
  provider.setCustomParameters({prompt:'select_account'});
  return {
    begin(signal:AbortSignal):Promise<SelectionOutcome>{
      if(signal.aborted||registry.signal.aborted)return Promise.resolve({status:'cancelled'});
      const initial=auth.currentUser;
      if(initial&&!initial.isAnonymous)return Promise.resolve({status:'unavailable'});
      let pending:Promise<UserCredential>;
      try{
        pending=initial?sdk.linkWithPopup(initial,provider):sdk.signInWithPopup(auth,provider);
      }catch{return Promise.resolve({status:'unavailable'});}
      return pending.then(result=>{
        if(signal.aborted||registry.signal.aborted)return {status:'cancelled'} as const;
        if(initial&&result.user.uid!==initial.uid)return {status:'collision'} as const;
        const identity=selectedGoogleIdentity(result.user);
        return identity?{status:'selected' as const,identity}:{status:'unavailable' as const};
      }).catch((error:unknown)=>{
        const code=typeof error==='object'&&error!==null&&'code' in error?error.code:null;
        if(code==='auth/credential-already-in-use'||code==='auth/account-exists-with-different-credential')
          return {status:'collision'} as const;
        return {status:code==='auth/popup-closed-by-user'||code==='auth/cancelled-popup-request'?'cancelled':'unavailable'} as const;
      });
    },
  };
}

/** Account-only broker adapter. The host supplies an exact approved auth destination and registers it only after G08 proof. */
export async function prepareAccountSelectionAdapter(auth:Auth,registry:ServiceRegistry,destination:string,onOutcome?:(outcome:SelectionOutcome)=>void):Promise<EffectAdapter>{
 const selection=await prepareGoogleSelection(auth,registry);
 return {purpose:'account-select',destination,maxBytes:4096,
  begin(effect,signal){
   if(effect.purpose!=='account-select'||effect.destination!==destination||effect.provider!=='google.com'||
    signal.aborted||registry.signal.aborted)throw new Error('POLICY_DENIED');
   return selection.begin(signal).then(result=>{
    if(signal.aborted||registry.signal.aborted)throw new Error('CANCELLED');
    onOutcome?.(result);
    return {status:result.status==='selected'?'complete':'denied'};
   });
  }};
}
