/** Only the static build inventory and same-origin assets are eligible for cold setup. */
export function staticSetupPath(path:string):boolean{
 return path==='/offline-manifest.json'||path==='/service-worker.js'||path==='/strict-shell.html'||
  path==='/manifest.webmanifest'||(/^\/(assets|icons)\/[A-Za-z0-9_.-]+\.(?:js|mjs|css|wasm|woff2?|ttf|svg|png|jpe?g|webp|json)$/.test(path)&&!path.includes('..'));
}
export function staticSetupDestination(value:string,origin:string):boolean{
 try{
  const url=new URL(value);
  return url.origin===origin&&url.href===value&&!url.username&&!url.password&&!url.search&&!url.hash&&
   (url.protocol==='https:'||(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))&&
   staticSetupPath(url.pathname);
 }catch{return false;}
}

export const STATIC_SETUP_KEY='origin:staticSetupLease';

/** Bound a crashed setup's durable worker permission to the existing two-minute setup budget. */
export const STATIC_SETUP_LEASE_MS=120000;
export function createStaticSetupLease(now=Date.now()):string{
 if(!Number.isSafeInteger(now)||now<=0)throw new Error('POLICY_DENIED');
 return crypto.randomUUID()+':'+now;
}
export function staticSetupLeaseRemaining(lease:unknown,now=Date.now()):number{
 if(typeof lease!=='string'||!Number.isSafeInteger(now))return 0;
 const match=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}:([1-9][0-9]{0,15})$/.exec(lease);
 if(!match)return 0;
 const issued=Number(match[1]);
 if(!Number.isSafeInteger(issued)||now<issued)return 0;
 return Math.max(0,STATIC_SETUP_LEASE_MS-(now-issued));
}
