import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

/** Disposable browser fixture: explicitly stages only synthetic build assets.
 * The test callback is not production authorization or provider evidence.
 */
export async function installOfflineShell(page:Page):Promise<void>{
 await page.goto('/');
 await page.evaluate(async()=>{
  const manifest=await (await fetch('/offline-manifest.json',{cache:'no-store',credentials:'omit',redirect:'error'})).json();
  const build=await (await fetch('/manifest.json',{cache:'no-store',credentials:'omit',redirect:'error'})).json();
  const path=build['src/sw/register.ts']?.file;
  if(typeof path!=='string'||!/^assets\/[A-Za-z0-9_.-]+\.js$/.test(path))throw new Error('Missing build entry');
  const module=await import('/'+path) as typeof import('../../src/sw/register');
  const controller=new AbortController();
  const prepared=await module.prepareOfflineShell(manifest,controller.signal,()=>true,(asset,signal)=>
   fetch(asset.path,{signal,cache:'no-store',credentials:'omit',redirect:'error'}));
  await module.registerPreparedShell(prepared,controller.signal,()=>true);
  await navigator.serviceWorker.ready;
 });
 await page.reload();
 await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true);
}
