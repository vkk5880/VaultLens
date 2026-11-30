import { z } from 'zod';

export const STRICT_CSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval' https://apis.google.com https://www.google.com https://www.gstatic.com; style-src 'self'; img-src 'self' data:; font-src 'self' data:; manifest-src 'self'; connect-src 'self' https://firebaseappcheck.googleapis.com https://content-firebaseappcheck.googleapis.com https://firebase.googleapis.com https://firebaseremoteconfig.googleapis.com https://firebaseremoteconfigrealtime.googleapis.com https://firebaseinstallations.googleapis.com https://firebasevertexai.googleapis.com https://firebaseai.googleapis.com https://generativelanguage.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://www.googleapis.com https://www.google.com https://www.gstatic.com wss://generativelanguage.googleapis.com wss://firebasevertexai.googleapis.com wss://firebaseai.googleapis.com; frame-src 'self' https://demo-vaultlens.firebaseapp.com https://accounts.google.com https://apis.google.com https://www.google.com https://recaptcha.google.com; worker-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'";
export const SHELL_PATH='/strict-shell.html';
export const READY_PATH='/.vaultlens-offline-ready';
const MAX_ASSET=64*1024*1024, MAX_TOTAL=256*1024*1024;
export const mimeTypes:Readonly<Record<string,readonly string[]>>=Object.freeze({
 html:['text/html'],js:['text/javascript','application/javascript'],mjs:['text/javascript','application/javascript'],
 css:['text/css'],wasm:['application/wasm'],woff:['font/woff','application/font-woff'],
 woff2:['font/woff2'],ttf:['font/ttf','application/x-font-ttf'],svg:['image/svg+xml'],
 png:['image/png'],jpg:['image/jpeg'],jpeg:['image/jpeg'],webp:['image/webp'],
 json:['application/json'],webmanifest:['application/manifest+json','application/json'],
});
export function allowedAssetPath(path:string):boolean {
 return path===SHELL_PATH||path==='/manifest.webmanifest'||
  (/^\/(assets|icons)\/[A-Za-z0-9_.-]+$/.test(path)&&!path.includes('..')&&
   !!mimeTypes[path.split('.').pop()??'']&&!path.endsWith('.map'));
}
const assetSchema=z.object({
 path:z.string().max(512).refine(allowedAssetPath),sha256:z.string().regex(/^[a-f0-9]{64}$/),
 bytes:z.number().int().min(1).max(MAX_ASSET),
}).strict();
const manifestSchema=z.object({
 version:z.literal(1),buildId:z.string().regex(/^[a-f0-9]{64}$/),
 schema:z.object({min:z.number().int().positive(),max:z.number().int().positive()}).strict(),
 assets:z.array(assetSchema).min(1).max(4096),
}).strict().refine(m=>m.schema.min<=m.schema.max&&m.assets.some(a=>a.path===SHELL_PATH)&&
 new Set(m.assets.map(a=>a.path)).size===m.assets.length&&m.assets.reduce((sum,a)=>sum+a.bytes,0)<=MAX_TOTAL);
export type AssetEntry=Readonly<z.infer<typeof assetSchema>>;
export type OfflineManifest=Readonly<{version:1;buildId:string;schema:Readonly<{min:number;max:number}>;assets:readonly AssetEntry[]}>;
export function readManifest(input:unknown):OfflineManifest {
 const m=manifestSchema.parse(input);
 return Object.freeze({...m,schema:Object.freeze(m.schema),assets:Object.freeze(m.assets.map(a=>Object.freeze(a)))});
}
export const cacheName=(manifest:OfflineManifest)=>'vaultlens-static:'+manifest.buildId;
export function mimeAllowed(path:string,type:string|null):boolean{
 return !!type&&!!mimeTypes[path.split('.').pop()??'']?.includes(type.split(';')[0]?.trim().toLowerCase()??'');
}
export function cacheRequestPath(raw:string,method:string,mode:string,origin:string,manifest:OfflineManifest):string|null {
 try{
  const u=new URL(raw);
  if(method!=='GET'||u.origin!==origin||u.username||u.password||u.search||u.hash)return null;
  if(mode==='navigate')return /^\/(?:index\.html|(?:workspace|chat|settings)(?:\/[A-Za-z0-9_-]+)*\/?)?$/.test(u.pathname)?SHELL_PATH:null;
  return manifest.assets.some(a=>a.path===u.pathname)?u.pathname:null;
 }catch{return null;}
}
export async function sha256(bytes:Uint8Array):Promise<string>{
 const digest=await crypto.subtle.digest('SHA-256',new Uint8Array(bytes));
 return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');
}
