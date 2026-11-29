/// <reference lib="webworker" />
import { DEVICE_ONLY,readExistingSettings } from '../core/storage/db';
import { STATIC_SETUP_KEY,staticSetupLeaseRemaining } from '../core/policy/static-setup';
import { cacheName,cacheRequestPath,readManifest,STRICT_CSP } from './cache-manifest';
import { workerStaticFetch } from './worker-setup';
import { ClientBarrier } from './client-barrier';
import { cacheReady } from './cache-stage';
import { workerUpdateStatus } from './worker-update';

const scope=globalThis as unknown as ServiceWorkerGlobalScope & {__VAULTLENS_OFFLINE_MANIFEST__?:unknown};
const barrier=new ClientBarrier();
const manifest=()=>readManifest(scope.__VAULTLENS_OFFLINE_MANIFEST__);
const failure=(status=503)=>new Response('Local asset unavailable.',{status,headers:{
 'Content-Type':'text/plain; charset=utf-8','Content-Security-Policy':STRICT_CSP,'Cache-Control':'no-store',
}});
async function onlinePermitted():Promise<boolean>{
 try{
  const rows=await readExistingSettings([DEVICE_ONLY,STATIC_SETUP_KEY]);
  if(!rows)return false;
  const [strict,lease]=rows;
  return strict?.value===false&&staticSetupLeaseRemaining(lease?.value)===0;
 }catch{return false;}
}
scope.addEventListener('install',event=>{
 // All bytes were staged by explicit setup. An update check never triggers asset downloads.
 event.waitUntil((async()=>{if(!await cacheReady(manifest(),scope.location.origin))throw new Error('CACHE_INCOMPLETE');})());
});
scope.addEventListener('fetch',event=>{
 event.respondWith((async()=>{
  try{
   const m=manifest(),origin=scope.location.origin,request=event.request;
   if(request.cache==='only-if-cached'&&request.mode!=='same-origin')return failure(403);
   const path=cacheRequestPath(request.url,request.method,request.mode,origin,m);
   if(!path){
    if(await onlinePermitted()){
     try{return await fetch(request);}catch{return failure();}
    }
    return failure(403);
   }
   if(!await caches.has(cacheName(m)))return failure();
   const cache=await caches.open(cacheName(m));
   // Never fetch on miss; never serve a partially staged build.
   const marker=await cache.match(origin+'/.vaultlens-offline-ready');
   if(!marker||await marker.text()!==m.buildId)return failure();
   return await cache.match(origin+path)??failure();
  }catch{return failure();}
 })());
});
scope.addEventListener('message',event=>{
 if(event.data?.type==='STATIC_FETCH'&&event.ports[0]){
  const source=event.source;
  if(!source||!('id' in source)||!('type' in source)||source.type!=='window'){event.ports[0].postMessage({ok:false});event.ports[0].close();return;}
  event.waitUntil(workerStaticFetch(event.data,source.id,scope.location.origin,event.ports[0]));return;
 }
 if(event.data?.type==='UPDATE_STATUS'&&event.ports[0]){
  const port=event.ports[0],source=event.source;
  event.waitUntil((async()=>{
   try{
    if(!source||!('id' in source)||!('type' in source)||source.type!=='window'){
     port.postMessage({status:'blocked-contexts'});return;
    }
    const m=manifest();
    if(!await cacheReady(m,scope.location.origin)){port.postMessage({status:'blocked-contexts'});return;}
    const clients=await scope.clients.matchAll({type:'all',includeUncontrolled:true});
    const status=await workerUpdateStatus(source.id,event.data.report,clients,m.schema);
    port.postMessage({status});
   }catch{port.postMessage({status:'blocked-contexts'});}
   finally{port.close();}
  })());return;
 }
 if(!event.ports[0]||!['SHELL_STATUS','SHELL_BARRIER'].includes(event.data?.type))return;
 const port=event.ports[0];
 event.waitUntil((async()=>{
  try{
   const m=manifest(),ready=await cacheReady(m,scope.location.origin);
   if(event.data.type==='SHELL_STATUS'){port.postMessage({buildId:m.buildId,schema:m.schema,ready});return;}
   const epoch=event.data.epoch,source=event.source;
   if(!ready||!source||!('id' in source)||!barrier.acknowledge(source.id,epoch)){port.postMessage({epoch,allContextsClosed:false});return;}
   const clients=await scope.clients.matchAll({type:'all',includeUncontrolled:true});
   port.postMessage({epoch,allContextsClosed:barrier.allClosed(clients,epoch)});
  }
  catch{port.postMessage({ready:false});}finally{port.close();}
 })());
});
