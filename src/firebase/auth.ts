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
export interface GoogleProfileMetadata{
  readonly uid:string;
  readonly email:string|null;
  readonly displayName:string|null;
  readonly photoURL:string|null;
}
function nonEmptyProfileField(value:string|null|undefined):string|null{
  if(typeof value!=='string')return null;
  const trimmed=value.trim();
  return trimmed.length>0?trimmed:null;
}
/** Extracts display metadata for a validated Google user without altering strict AccountScope identity checks. */
export function readGoogleProfileMetadata(user:User|null):GoogleProfileMetadata|null{
  const identity=selectedGoogleIdentity(user);
  if(!identity||!user)return null;
  const googleProvider=user.providerData.find(p=>p.providerId==='google.com');
  return Object.freeze({
    uid:identity.uid,
    email:nonEmptyProfileField(user.email)??nonEmptyProfileField(googleProvider?.email),
    displayName:nonEmptyProfileField(user.displayName)??nonEmptyProfileField(googleProvider?.displayName),
    photoURL:nonEmptyProfileField(user.photoURL)??nonEmptyProfileField(googleProvider?.photoURL),
  });
}
export type SelectionOutcome={status:'selected';identity:GoogleIdentity}|{status:'cancelled'|'collision'|'unavailable'};

function errorCode(error:unknown):string|null{
  if(typeof error==='object'&&error!==null&&'code' in error&&typeof error.code==='string'){
    return error.code;
  }
  return null;
}

function mapSelectionError(error:unknown):SelectionOutcome{
  const code=errorCode(error);
  if(code==='auth/credential-already-in-use'||code==='auth/account-exists-with-different-credential'){
    return {status:'collision'};
  }
  if(
    code==='auth/popup-closed-by-user'||
    code==='auth/cancelled-popup-request'||
    code==='auth/user-cancelled'
  ){
    return {status:'cancelled'};
  }
  return {status:'unavailable'};
}

type PopupRaceOutcome=
  |{readonly kind:'credential';readonly credential:UserCredential}
  |{readonly kind:'cancelled'};

const POPUP_ARM_DELAY_MS=400;
const POPUP_FOCUS_SETTLE_MS=1200;

function racePopupWithCloseDetector(
  popupPromise:Promise<UserCredential>,
  auth:Auth,
  signal:AbortSignal,
  registrySignal:AbortSignal,
):Promise<PopupRaceOutcome>{
  if(typeof window==='undefined'){
    return popupPromise.then((credential):PopupRaceOutcome=>({kind:'credential',credential}));
  }
  return new Promise<PopupRaceOutcome>((resolve,reject)=>{
    let settled=false;
    let armed=false;
    let armTimer:ReturnType<typeof setTimeout>|undefined;
    let focusReturnTimer:ReturnType<typeof setTimeout>|undefined;

    const cleanup=()=>{
      if(armTimer!==undefined){
        clearTimeout(armTimer);
        armTimer=undefined;
      }
      if(focusReturnTimer!==undefined){
        clearTimeout(focusReturnTimer);
        focusReturnTimer=undefined;
      }
      window.removeEventListener('blur',handleWindowBlur);
      window.removeEventListener('focus',handleWindowFocus);
      if(typeof document!=='undefined'){
        document.removeEventListener('visibilitychange',handleVisibilityChange);
      }
      signal.removeEventListener('abort',handleAbort);
      registrySignal.removeEventListener('abort',handleAbort);
    };

    const finish=(outcome:PopupRaceOutcome)=>{
      if(settled)return;
      settled=true;
      cleanup();
      resolve(outcome);
    };

    const fail=(error:unknown)=>{
      if(settled)return;
      settled=true;
      cleanup();
      reject(error);
    };

    const scheduleReturnCheck=()=>{
      if(settled||!armed)return;
      if(focusReturnTimer!==undefined){
        clearTimeout(focusReturnTimer);
      }
      focusReturnTimer=setTimeout(()=>{
        focusReturnTimer=undefined;
        if(settled)return;
        if(!selectedGoogleIdentity(auth.currentUser)){
          finish({kind:'cancelled'});
        }
      },POPUP_FOCUS_SETTLE_MS);
    };

    const handleWindowBlur=()=>{
      armed=true;
      if(focusReturnTimer!==undefined){
        clearTimeout(focusReturnTimer);
        focusReturnTimer=undefined;
      }
    };

    const handleWindowFocus=()=>{
      scheduleReturnCheck();
    };

    const handleVisibilityChange=()=>{
      if(typeof document!=='undefined'&&document.visibilityState==='visible'){
        scheduleReturnCheck();
      }
    };

    const handleAbort=()=>{
      finish({kind:'cancelled'});
    };

    if(signal.aborted||registrySignal.aborted){
      finish({kind:'cancelled'});
      return;
    }

    armTimer=setTimeout(()=>{
      armTimer=undefined;
      armed=true;
    },POPUP_ARM_DELAY_MS);

    window.addEventListener('blur',handleWindowBlur);
    window.addEventListener('focus',handleWindowFocus);
    if(typeof document!=='undefined'){
      document.addEventListener('visibilitychange',handleVisibilityChange);
    }
    signal.addEventListener('abort',handleAbort,{once:true});
    registrySignal.addEventListener('abort',handleAbort,{once:true});

    popupPromise.then(
      credential=>finish({kind:'credential',credential}),
      error=>fail(error),
    );
  });
}

const PERSISTED_AUTH_READY_TIMEOUT_MS=5000;

/** Subscribes to Firebase Auth state changes and reports validated Google identity or null. */
export async function observeAuthState(
  auth:Auth,
  onChange:(identity:GoogleIdentity|null,user:User|null)=>void,
):Promise<()=>void>{
  const sdk=await import('firebase/auth');
  return sdk.onAuthStateChanged(auth,user=>onChange(selectedGoogleIdentity(user),user));
}

/** Waits for persisted Firebase Auth state hydration and returns validated Google identity and profile metadata. */
export async function waitForPersistedGoogleUser(
  auth:Auth,
  signal?:AbortSignal,
):Promise<{identity:GoogleIdentity;profile:GoogleProfileMetadata}|null>{
  if(signal?.aborted)return null;
  if(typeof auth.authStateReady==='function'){
    await new Promise<void>(resolve=>{
      let settled=false;
      const finish=()=>{
        if(settled)return;
        settled=true;
        clearTimeout(timer);
        signal?.removeEventListener('abort',finish);
        resolve();
      };
      const timer=setTimeout(finish,PERSISTED_AUTH_READY_TIMEOUT_MS);
      signal?.addEventListener('abort',finish,{once:true});
      auth.authStateReady().then(finish,finish);
    });
  }
  if(signal?.aborted)return null;
  const user=auth.currentUser;
  const identity=selectedGoogleIdentity(user);
  if(!identity)return null;
  const profile:GoogleProfileMetadata=readGoogleProfileMetadata(user)??Object.freeze({
    uid:identity.uid,
    email:user?.email??null,
    displayName:user?.displayName??null,
    photoURL:user?.photoURL??null,
  });
  return {identity,profile};
}

/** Signs out the current Firebase Auth session. */
export async function signOutGoogle(auth:Auth):Promise<void>{
  const sdk=await import('firebase/auth');
  await sdk.signOut(auth);
}

/** Adapter preparation is inert. Registration requires the Group 03 account-auth admission extension and G08 proof.
 * The host must invoke begin synchronously inside its verified account-selection handoff; never from a UI handler.
 */
export async function prepareGoogleSelection(auth:Auth,registry:ServiceRegistry){
  const sdk=await import('firebase/auth');
  const provider=new sdk.GoogleAuthProvider();
  provider.setCustomParameters({prompt:'select_account'});
  const finalize=(result:UserCredential,initial:User|null,signal:AbortSignal):SelectionOutcome=>{
    if(signal.aborted||registry.signal.aborted)return {status:'cancelled'};
    if(initial&&result.user.uid!==initial.uid)return {status:'collision'};
    const identity=selectedGoogleIdentity(result.user);
    return identity?{status:'selected',identity}:{status:'unavailable'};
  };
  return {
    async begin(signal:AbortSignal):Promise<SelectionOutcome>{
      if(signal.aborted||registry.signal.aborted)return {status:'cancelled'};
      const initial=auth.currentUser;
      if(initial&&!initial.isAnonymous){
        const existing=selectedGoogleIdentity(initial);
        return existing?{status:'selected',identity:existing}:{status:'unavailable'};
      }
      try{
        const popupPromise=initial?sdk.linkWithPopup(initial,provider):sdk.signInWithPopup(auth,provider);
        const raced=await racePopupWithCloseDetector(popupPromise,auth,signal,registry.signal);
        if(raced.kind==='cancelled')return {status:'cancelled'};
        return finalize(raced.credential,initial,signal);
      }catch(error){
        if(errorCode(error)==='auth/popup-blocked'){
          if(signal.aborted||registry.signal.aborted)return {status:'cancelled'};
          try{
            await (initial?sdk.linkWithRedirect(initial,provider):sdk.signInWithRedirect(auth,provider));
            if(signal.aborted||registry.signal.aborted)return {status:'cancelled'};
            const redirectedUser=auth.currentUser;
            if(redirectedUser){
              if(initial&&redirectedUser.uid!==initial.uid)return {status:'collision'};
              const identity=selectedGoogleIdentity(redirectedUser);
              if(identity)return {status:'selected',identity};
            }
            return {status:'cancelled'};
          }catch(redirectError){
            return mapSelectionError(redirectError);
          }
        }
        return mapSelectionError(error);
      }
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
