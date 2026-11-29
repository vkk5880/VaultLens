import { test,expect } from '@playwright/test';
import { installOfflineShell } from './offline-setup';

function restrictive(csp:string|undefined){
 expect(csp).toBeDefined();
 for(const directive of ["default-src 'none'","object-src 'none'","base-uri 'none'","frame-ancestors 'none'","form-action 'none'"])
  expect(csp).toContain(directive);
 expect(csp).not.toContain("'unsafe-eval'");
 expect(csp).not.toMatch(/(?:^|\s)https:(?:\s|;|$)/);
 expect(csp).not.toContain('*');
}
test('cached document is restrictive and connected cache misses do not fall through',async({page})=>{
 await installOfflineShell(page);
 const response=await page.goto('/chat/synthetic');
 expect(response?.fromServiceWorker()).toBe(true);
 restrictive(response?.headers()['content-security-policy']);
 const denied=await page.evaluate(async()=>{
  const response=await fetch('/__/auth/handler');
  return response.status;
 });
 expect(denied).toBe(403);
});
test('actual HTTPS Hosting headers and worker CSP',async({request},info)=>{
 test.skip(info.project.name!=='hosted','Requires explicit HTTPS deployment; not local proof.');
 const root=await request.get('/');
 expect(root.ok()).toBe(true);
 const headers=root.headers();
 restrictive(headers['content-security-policy']);
 expect(headers['x-content-type-options']).toBe('nosniff');
 expect(headers['referrer-policy']).toBe('no-referrer');
 expect(headers['strict-transport-security']).toContain('max-age=');
 expect(headers['permissions-policy']).toContain('camera=()');
 const worker=await request.get('/service-worker.js');
 expect(worker.ok()).toBe(true);
 restrictive(worker.headers()['content-security-policy']);
 expect(worker.headers()['cache-control']).toContain('no-cache');
 expect(worker.headers()['service-worker-allowed']).toBe('/');
 expect((await request.get('/api/synthetic-missing')).status()).toBe(404);
});
