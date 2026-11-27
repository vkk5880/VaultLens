import {expect,test} from '@playwright/test';

test('baseline local workspace requires no account and keeps both sync tiers disabled',async({page,context,baseURL})=>{
 if(!baseURL)throw new Error('Explicit browser target required');
 const origin=new URL(baseURL).origin,external:string[]=[];
 context.on('request',request=>{
  const url=new URL(request.url());
  if(['http:','https:'].includes(url.protocol)&&url.origin!==origin)external.push(url.origin);
 });
 await page.goto('/');
 const account=page.getByRole('region',{name:'Optional sync account'});
 const sync=page.getByRole('region',{name:'Encrypted sync'});
 await expect(account.getByRole('button',{name:'Select Google account'})).toBeDisabled();
 for(const name of ['Normal chats and notes','Vault chats and notes']){
  const option=sync.getByRole('checkbox',{name});await expect(option).not.toBeChecked();await expect(option).toBeDisabled();
 }
 const workspace=page.getByRole('region',{name:'Local knowledge'});
 await expect(workspace.getByText('Local storage ready.')).toBeVisible();
 await workspace.getByLabel('Title',{exact:true}).fill('G06 synthetic local record');
 await workspace.getByLabel('Note',{exact:true}).fill('Synthetic local-only sync fixture');
 await workspace.getByRole('button',{name:'Save note'}).click();
 await expect(workspace.getByRole('button',{name:'G06 synthetic local record (note)'})).toBeVisible();
 await page.reload();
 await expect(workspace.getByRole('button',{name:'G06 synthetic local record (note)'})).toBeVisible();
 await expect(account.getByRole('button',{name:'Select Google account'})).toBeDisabled();
 expect(external).toEqual([]);
});
