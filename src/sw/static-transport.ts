import type { TransportAdapter } from '../core/policy/egress';
import type { Payload } from '../core/policy/payload';
import { isControlPayload } from '../core/policy/payload';
import { staticSetupDestination } from '../core/policy/static-setup';
import { checkedAsset } from './cache-stage';
import { readManifest } from './cache-manifest';
import type { AssetEntry,OfflineManifest } from './cache-manifest';

export const STATIC_ADAPTER='static-build';
export const STATIC_MAX_BYTES=4096;
export function staticPayload(destination:string):Payload{
 return {purpose:'asset-setup',destination,backend:STATIC_ADAPTER,project:'local-shell',model:'static-v1',
  system:'',query:'',history:[],snippets:[],attachments:[],tools:[],toolResults:[],
  config:{temperature:0,maxOutputTokens:1,mode:'ONLY_IN_CLOUD',grounding:'none'},urls:[],headers:{}};
}
export function staticAdapter(path:string,action:(signal:AbortSignal)=>Promise<void>):TransportAdapter{
 const destination=new URL(path,location.origin).href;
 if(!staticSetupDestination(destination,location.origin))throw new Error('POLICY_DENIED');
 return Object.freeze({destination,backend:STATIC_ADAPTER,project:'local-shell',model:'static-v1',
  purposes:['asset-setup'] as const,maxBytes:STATIC_MAX_BYTES,mode:'ONLY_IN_CLOUD' as const,grounding:'none' as const,
  tools:[],media:false,begin(payload:Payload,signal:AbortSignal){
   if(signal.aborted||!isControlPayload(payload)||payload.purpose!=='asset-setup'||payload.destination!==destination)
    return Promise.reject(new Error('POLICY_DENIED'));
   return action(signal).then(()=>({ok:true}));
  }});
}
function staticFetch(path:string,signal:AbortSignal):Promise<Response>{
 if(navigator.serviceWorker?.controller||signal.aborted)throw new Error('SETUP_REQUIRES_UNCONTROLLED_SHELL');
 return fetch(path,{method:'GET',credentials:'omit',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',signal});
}
export async function fetchManifest(signal:AbortSignal):Promise<OfflineManifest>{
 const path='/offline-manifest.json',res=await staticFetch(path,signal);
 if(!res.ok||res.redirected||res.type!=='basic'||res.url!==location.origin+path||
  !res.headers.get('content-type')?.toLowerCase().startsWith('application/json')||!res.body)throw new Error('INVALID_ASSET');
 const reader=res.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let text='',size=0;
 try{
  while(!signal.aborted){
   const {value,done}=await reader.read();if(done)break;
   size+=value.length;if(size>1024*1024)throw new Error('INVALID_ASSET');
   text+=decoder.decode(value,{stream:true});
  }
  if(signal.aborted)throw new Error('CANCELLED');
  return readManifest(JSON.parse(text+decoder.decode()));
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
export async function fetchAsset(asset:AssetEntry,signal:AbortSignal):Promise<Response>{
 const response=await staticFetch(asset.path,signal);
 // Drain and validate inside the broker ticket. The bounded clone remains readable
 // after the broker closes its AbortSignal; stageCache validates it again.
 const copy=response.clone();
 try{await checkedAsset(response,asset,location.origin,signal);return copy;}
 catch(error){void copy.body?.cancel().catch(()=>{});throw error;}
}
