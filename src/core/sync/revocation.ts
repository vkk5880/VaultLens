import {z} from 'zod';
import {identity,epoch} from '../contracts/domain';
import type {KnowledgeDb} from '../storage/db';
import type {AccountSelection} from './account-scope';
import {cleanupIntent} from './cleanup-adapter';

const revokeIntent=z.object({uid:z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),tier:z.enum(['NORMAL','VAULT']),epoch}).strict();
export async function readRevocation(db:KnowledgeDb,s:AccountSelection,id:string){
 const key='sync:revoke:'+s.profileId+':'+identity.parse(id),row=await db.settings.get(key);
 if(typeof row?.value!=='string')return null;
 const intent=revokeIntent.parse(JSON.parse(row.value));
 return intent.uid===s.uid&&intent.epoch<=s.policyEpoch?{key,raw:row.value,...intent}:null;
}
export async function pendingSyncActions(db:KnowledgeDb,s:AccountSelection){
 const actions:{id:string;kind:'revoke'|'cleanup';tier:'NORMAL'|'VAULT'}[]=[];
 for(const kind of ['revoke','cleanup'] as const){
  const prefix='sync:'+kind+':'+s.profileId+':';
  const rows=await db.settings.where('key').startsWith(prefix).limit(1001).toArray();
  if(rows.length>1000)throw new Error('QUOTA');
  for(const row of rows){
   if(typeof row.value!=='string')throw new Error('INVALID_INPUT');
   const value=(kind==='revoke'?revokeIntent:cleanupIntent).parse(JSON.parse(row.value));
   if(value.uid===s.uid)actions.push({id:identity.parse(row.key.slice(prefix.length)),kind,tier:value.tier});
  }
 }
 return actions;
}
