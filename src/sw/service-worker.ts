/// <reference lib="webworker" />
import { cacheName,cacheRequestPath,readManifest,STRICT_CSP } from './cache-manifest';
import { cacheReady } from './cache-stage';

const scope=globalThis as unknown as ServiceWorkerGlobalScope & {__VAULTLENS_OFFLINE_MANIFEST__?:unknown};
const manifest=()=>readManifest(scope.__VAULTLENS_OFFLINE_MANIFEST__);
const failure=(status=503)=>new Response('Local asset unavailable.',{status,headers:{
 'Content-Type':'text/plain; charset=utf-8','Content-Security-Policy':STRICT_CSP,'Cache-Control':'no-store',
}});
scope.addEventListener('install',event=>{
 // All bytes were staged by explicit setup. An update check never triggers asset downloads.
 event.waitUntil((async()=>{if(!await cacheReady(manifest(),scope.location.origin))throw new Error('CACHE_INCOMPLETE');})());
});
scope.addEventListener('fetch',event=>{
 event.respondWith((async()=>{
  try{
   const m=manifest(),origin=scope.location.origin,request=event.request;
   const path=cacheRequestPath(request.url,request.method,request.mode,origin,m);
   if(!path)return failure(403);
   if(!await caches.has(cacheName(m)))return failure();
   const cache=await caches.open(cacheName(m));
   // Never fetch on miss; never serve a partially staged build.
   if(!await cache.match(origin+'/.vaultlens-offline-ready'))return failure();
   return await cache.match(origin+path)??failure();
  }catch{return failure();}
 })());
});
scope.addEventListener('message',event=>{
 if(event.data?.type!=='SHELL_STATUS'||!event.ports[0])return;
 const port=event.ports[0];
 event.waitUntil((async()=>{
  try{const m=manifest();port.postMessage({buildId:m.buildId,schema:m.schema,ready:await cacheReady(m,scope.location.origin)});}
  catch{port.postMessage({ready:false});}finally{port.close();}
 })());
});
