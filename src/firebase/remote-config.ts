import type { FirebaseApp } from 'firebase/app';
import type { ServiceRegistry } from './service-registry';
import { DEFAULT_CONFIG, parseConfig } from '../core/policy/config-snapshot';
import type { ConfigSnapshot } from '../core/policy/config-snapshot';
export const CONFIG_FETCH_INTERVAL = 12*60*60*1000;
export const CONFIG_FETCH_TIMEOUT = 10000;

/** Manual broker adapter building block. Never initialize or fetch on local boot. */
export async function prepareRemoteConfig() {
 const sdk=await import('firebase/remote-config');
 return (app:FirebaseApp,registry:ServiceRegistry,fallbackModel?:string) => {
  if(registry.signal.aborted||!app.options.projectId) throw new Error('POLICY_DENIED');
  const project=app.options.projectId;
  const rc=sdk.getRemoteConfig(app);
  rc.settings={minimumFetchIntervalMillis:CONFIG_FETCH_INTERVAL,fetchTimeoutMillis:CONFIG_FETCH_TIMEOUT};
  let pending=false, lastAttempt=0;
  return {
   begin(signal:AbortSignal):Promise<ConfigSnapshot|null> {
    const now=Date.now();
    if(pending||signal.aborted||registry.signal.aborted||now<lastAttempt||
     (lastAttempt!==0&&now-lastAttempt<CONFIG_FETCH_INTERVAL)) return Promise.resolve(null);
    pending=true;
    const previous=rc.fetchTimeMillis;
    // Start SDK request synchronously in Group 03 broker's begin callback.
    return sdk.fetchConfig(rc).then(async()=>{
     if(signal.aborted||registry.signal.aborted||rc.lastFetchStatus!=='success'||
      rc.fetchTimeMillis<=previous||rc.fetchTimeMillis<now) return null;
     await sdk.activate(rc);
     if(signal.aborted||registry.signal.aborted) return null;
     const value=sdk.getValue(rc,'vaultlens_config');
     if(value.getSource()!=='remote'){
      if(!fallbackModel) return null;
      const fallback=parseConfig({schema:1,version:1,config:{...DEFAULT_CONFIG,cloud_model:fallbackModel,live_enabled:true,sync_enabled:true}},project,rc.fetchTimeMillis,Date.now());
      if(fallback) lastAttempt=Date.now();
      return fallback;
     }
     const snapshot=parseConfig(JSON.parse(value.asString()),project,rc.fetchTimeMillis,Date.now());
     if(snapshot) lastAttempt=Date.now();
     return snapshot;
    }).catch(()=>null).finally(()=>{pending=false;});
   },
  };
 };
}
