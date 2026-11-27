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
