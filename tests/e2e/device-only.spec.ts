import { test,expect } from '@playwright/test';
import { installOfflineShell } from './offline-setup';

test('prepared static shell reloads offline and denies unknown requests while connected',async({page,context})=>{
 await installOfflineShell(page);
 const blocked=await page.evaluate(async()=>{
  const paths=['/api/private','/assets/missing.js','/manifest.webmanifest?secret=synthetic'];
  return Promise.all(paths.map(path=>fetch(path).then(r=>r.status)));
 });
 expect(blocked).toEqual([403,403,403]);
 const post=await page.evaluate(()=>fetch('/api/private',{method:'POST',body:'synthetic'}).then(r=>r.status));
 expect(post).toBe(403);
 const keys=await page.evaluate(async()=>{
  const names=await caches.keys();
  const requests=await Promise.all(names.filter(n=>n.startsWith('vaultlens-static:')).map(async n=>
   (await (await caches.open(n)).keys()).map(r=>new URL(r.url).pathname+new URL(r.url).search)));
  return requests.flat();
 });
 expect(keys.length).toBeGreaterThan(1);
 expect(keys.every(p=>!p.includes('?')&&!p.includes('/api/')&&!p.includes('synthetic'))).toBe(true);
 await context.setOffline(true);
 try{
  const response=await page.goto('/workspace/local');
  expect(response?.fromServiceWorker()).toBe(true);
  await expect(page.getByRole('main',{name:'VaultLens workspace'})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
 }finally{await context.setOffline(false);}
});
