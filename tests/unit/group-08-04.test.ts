import 'fake-indexeddb/auto';
import {KnowledgeDb,DEVICE_ONLY,POLICY_EPOCH} from '../../src/core/storage/db';
import {pendingWorkspaceWrites} from '../../src/core/storage/storage-management';
import { describe,expect,it } from 'vitest';
import { readManifest,cacheRequestPath,mimeAllowed,SHELL_PATH } from '../../src/sw/cache-manifest';
import { offlineReadiness } from '../../src/sw/readiness';
const origin='https://vault.example';
const entry={path:SHELL_PATH,sha256:'a'.repeat(64),bytes:42};
const manifest=readManifest({version:1,buildId:'b'.repeat(64),schema:{min:3,max:3},assets:[entry,{...entry,path:'/assets/app-123.js'}]});
describe('static cache boundary',()=>{
 it('allows only exact static GET and known navigation',()=>{
  expect(cacheRequestPath(origin+'/chat/abc','GET','navigate',origin,manifest)).toBe(SHELL_PATH);
  expect(cacheRequestPath(origin+'/assets/app-123.js','GET','cors',origin,manifest)).toBe('/assets/app-123.js');
  for(const [url,method,mode] of [[origin+'/api','GET','navigate'],[origin+'/assets/app-123.js?token=x','GET','cors'],
   [origin+'/','POST','navigate'],['https://other.example/','GET','navigate'],[origin+'/__/auth/handler','GET','navigate'],
   [origin+'/unknown.js','GET','cors']] as const)
   expect(cacheRequestPath(url,method,mode,origin,manifest)).toBeNull();
 });
 it('rejects invalid manifests, duplicate paths and unsupported MIME',()=>{
  expect(()=>readManifest({...manifest,assets:[entry,entry]})).toThrow();
  expect(()=>readManifest({...manifest,assets:[entry,{...entry,path:'/private.json'}]})).toThrow();
  expect(()=>readManifest({...manifest,assets:[{...entry,sha256:'invalid'}]})).toThrow();
  expect(mimeAllowed('/assets/app.js','text/html')).toBe(false);
  expect(mimeAllowed('/assets/app.js','text/javascript; charset=utf-8')).toBe(true);
 });
 it('does not confuse cached shell with model or database readiness',()=>{
  const shell={ready:true,buildId:manifest.buildId,schema:manifest.schema};
  expect(offlineReadiness(shell,true,false,true).fullyReady).toBe(false);
  expect(offlineReadiness(shell,true,true,true).fullyReady).toBe(true);
 });
});

it('counts unfinished durable work only within the current profile',async()=>{
 const db=new KnowledgeDb(),profile=crypto.randomUUID(),other=crypto.randomUUID(),id=crypto.randomUUID();
 try{
  await db.open();
  await db.settings.bulkPut([{key:POLICY_EPOCH,value:3},{key:DEVICE_ONLY,value:true},{key:'sync:cleanup:'+profile+':'+id,value:'{}'}]);
  await db.jobs.bulkPut([
   {profileId:profile,id,recordId:id,revision:1,policyEpoch:3,stage:'QUEUED',attempts:0,leaseUntil:0,claim:''},
   {profileId:other,id,recordId:id,revision:1,policyEpoch:3,stage:'QUEUED',attempts:0,leaseUntil:0,claim:''}
  ]);
  await db.dirty.put({profileId:profile,id,revision:1,sequence:1,policyEpoch:3});
  await db.mutationJournal.put({profileId:profile,operationId:id,id,state:'CLEANED',kind:'edit',revision:1});
  expect(await pendingWorkspaceWrites(db,profile)).toEqual({epoch:3,strict:true,pendingWrites:3});
 }finally{db.close();await db.delete();}
});
