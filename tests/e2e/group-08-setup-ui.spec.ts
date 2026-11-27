import {test,expect} from '@playwright/test';
test('explicit workspace setup stages static shell and restores durable Device Only',async({page,context})=>{
 await page.goto('/');
 await expect(page.getByRole('button',{name:'Prepare offline application'})).toBeVisible();
 page.once('dialog',dialog=>void dialog.accept());
 await page.getByRole('button',{name:'Prepare offline application'}).click();
 await expect(page.getByText(/Shell installation pending/)).toBeVisible({timeout:120000});
 await page.evaluate(()=>navigator.serviceWorker.ready.then(()=>true));
 const state=await page.evaluate(()=>new Promise<{strict:boolean;lease:boolean}>((resolve,reject)=>{
  const open=indexedDB.open('vaultlens-knowledge');
  open.onerror=()=>reject(new Error('storage unavailable'));
  open.onsuccess=()=>{
   const db=open.result,store=db.transaction('settings','readonly').objectStore('settings');
   const strict=store.get('origin:deviceOnly'),lease=store.get('origin:staticSetupLease');
   store.transaction.oncomplete=()=>{db.close();resolve({strict:strict.result?.value===true,lease:!!lease.result});};
  };
 }));
 expect(state).toEqual({strict:true,lease:false});
 await page.reload();
 await expect.poll(()=>page.evaluate(()=>!!navigator.serviceWorker.controller)).toBe(true);
 await context.setOffline(true);
 try{await page.reload();await expect(page.getByRole('main')).toBeVisible();}
 finally{await context.setOffline(false);}
});
