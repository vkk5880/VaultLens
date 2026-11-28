import {readFileSync} from 'node:fs';
import {afterAll,beforeAll,beforeEach,describe,it} from 'vitest';
import {assertFails,assertSucceeds,initializeTestEnvironment} from '@firebase/rules-unit-testing';
import type {RulesTestEnvironment} from '@firebase/rules-unit-testing';
import {collection,deleteDoc,doc,getDocFromServer,getDocsFromServer,limit,query,setDoc,updateDoc,where,writeBatch} from 'firebase/firestore';
import type {Firestore} from 'firebase/firestore';

const projectId='demo-vaultlens-g06-rules',uid='synthetic-owner',other='synthetic-other';
const id=()=>crypto.randomUUID(),root='users/'+uid;
const keyId=id(),namespace=id(),deviceId=id(),recordId=id();
const settings={generation:2,normal:true,vault:false,normalKeyId:keyId,vaultKeyId:null};
const key={version:1,namespace,tier:'NORMAL',writerDeviceId:deviceId};
const device={generation:2,active:true,namespace,tier:'NORMAL',keyId};
const claims=(user:string)=>({firebase:{sign_in_provider:'google.com' as const,identities:{'google.com':[user]}}});
let env:RulesTestEnvironment;
function fixture(){
 const record={version:1,namespace,tier:'NORMAL',revision:id(),recordId,operationId:id(),deviceId,generation:2,keyId,
  localRevision:1,baseRevision:null as string|null,tombstone:false,iv:'AAAAAAAAAAAAAAAA',ciphertext:'AAAAAAAAAAAAAAAAAAAAAA',digest:'a'.repeat(64)};
 const receipt={operationId:record.operationId,recordId,targetRevision:record.revision,generation:record.generation,
  digest:record.digest,deviceId,namespace,tier:record.tier,result:'applied'};
 return {record,receipt};
}
function owner():Firestore{return env.authenticatedContext(uid,claims(uid)).firestore() as unknown as Firestore;}
function write(db:Firestore,record:ReturnType<typeof fixture>['record'],receipt:ReturnType<typeof fixture>['receipt']){
 const batch=writeBatch(db);batch.set(doc(db,root+'/records/'+recordId),record);
 batch.set(doc(db,root+'/operations/'+receipt.operationId),receipt);return batch.commit();
}
beforeAll(async()=>{
 const host=process.env.FIRESTORE_EMULATOR_HOST;
 if(!host||!/^127\.0\.0\.1:[1-9]\d{0,4}$/.test(host)||Number(host.split(':')[1])>65535)throw new Error('Loopback emulator required');
 const baseline=readFileSync('firestore.rules','utf8'),gate='function syncEnabled() { return false; }';
 if(baseline.split(gate).length!==2)throw new Error('Expected one disabled release gate');
 // Separate demo namespace; never modify the repository rules or the baseline emulator project.
 env=await initializeTestEnvironment({projectId,firestore:{host:'127.0.0.1',port:Number(host.split(':')[1]),rules:baseline.replace(gate,'function syncEnabled() { return true; }')}});
},30000);
beforeEach(async()=>{
 await env.clearFirestore();
 await env.withSecurityRulesDisabled(async c=>{
  const db=c.firestore();
  await setDoc(doc(db,root+'/settings/sync'),settings);
  await setDoc(doc(db,root+'/keys/'+keyId),key);
  await setDoc(doc(db,root+'/devices/'+deviceId),device);
 });
},30000);
afterAll(async()=>{if(env){await env.clearFirestore();await env.cleanup();}});
describe('optional owner-scoped encrypted sync rules (isolated emulator only)',()=>{
 it('accepts owner CAS with companion receipt and bounded tier query',async()=>{
  const db=owner(),{record,receipt}=fixture();
  await assertSucceeds(write(db,record,receipt));
  await assertSucceeds(getDocFromServer(doc(db,root+'/records/'+recordId)));
  await assertSucceeds(getDocFromServer(doc(db,root+'/operations/'+receipt.operationId)));
  await assertSucceeds(getDocsFromServer(query(collection(db,root+'/records'),where('tier','==','NORMAL'),where('namespace','==',namespace),limit(20))));
  await assertFails(getDocsFromServer(collection(db,root+'/records')));
  await assertFails(updateDoc(doc(db,root+'/operations/'+receipt.operationId),{digest:'b'.repeat(64)}));
 },30000);
 it('rejects unauthenticated, anonymous and cross-owner access even with real documents',async()=>{
  const {record,receipt}=fixture();await assertSucceeds(write(owner(),record,receipt));
  for(const c of [env.unauthenticatedContext(),env.authenticatedContext(uid,{firebase:{sign_in_provider:'anonymous' as const,identities:{}}}),env.authenticatedContext(other,claims(other))]){
   const db=c.firestore() as unknown as Firestore;await assertFails(getDocFromServer(doc(db,root+'/records/'+recordId)));
   await assertFails(getDocFromServer(doc(db,root+'/operations/'+receipt.operationId)));
   await assertFails(write(db,record,receipt));
  }
 },30000);
 it('denies direct writes, extra fields, stale generation, wrong receipts, chunks and ungranted cleanup',async()=>{
  const db=owner(),{record,receipt}=fixture();
  await assertFails(setDoc(doc(db,root+'/records/'+recordId),record));
  await assertFails(setDoc(doc(db,root+'/operations/'+receipt.operationId),receipt));
  await assertFails(write(db,{...record,title:'synthetic plaintext'} as typeof record,receipt));
  await assertFails(write(db,{...record,generation:1},{...receipt,generation:1}));
  await assertFails(write(db,record,{...receipt,digest:'b'.repeat(64)}));
  await assertFails(write(db,{...record,ciphertext:'x'.repeat(131073)},receipt));
  await assertSucceeds(write(db,record,receipt));
  await assertFails(setDoc(doc(db,root+'/records/'+recordId+'/chunks/'+id()),{ciphertext:record.ciphertext}));
  await assertFails(deleteDoc(doc(db,root+'/records/'+recordId)));
  const next=fixture();
  await assertFails(write(db,{...next.record,localRevision:2,baseRevision:null},next.receipt));
  await assertSucceeds(updateDoc(doc(db,root+'/settings/sync'),{generation:3,normal:false}));
  await assertFails(getDocFromServer(doc(db,root+'/records/'+recordId)));
  await assertFails(write(db,{...next.record,baseRevision:record.revision,localRevision:2},next.receipt));
 },30000);
});
