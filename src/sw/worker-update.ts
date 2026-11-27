import Dexie from 'dexie';
import { DEVICE_ONLY,POLICY_EPOCH } from '../core/storage/db';
import { UpdateContextRegistry } from './update-coordinator';
import type { UpdateStatus } from './update-coordinator';

const reports=new UpdateContextRegistry();
/** Read existing settings without opening a migration or creating any update authority. */
export async function workerUpdateStatus(clientId:string,raw:unknown,clients:readonly {id:string;type:string}[],
 range:Readonly<{min:number;max:number}>):Promise<UpdateStatus>{
 const db=new Dexie('vaultlens-knowledge');
 try{
  await db.open();
  const settings=db.table('settings');
  const [strict,epoch]=await db.transaction('r',settings,()=>Promise.all([settings.get(DEVICE_ONLY),settings.get(POLICY_EPOCH)]));
  if(strict?.value!==true||typeof epoch?.value!=='number'||!Number.isSafeInteger(epoch.value)||epoch.value<0)return 'blocked-contexts';
  const now=Date.now();
  // Prune expired entries before accepting another context.
  reports.status(clients,epoch.value,range,now);
  if(!clients.some(c=>c.id===clientId&&c.type==='window')||!reports.report(clientId,raw,epoch.value,now))return 'blocked-contexts';
  return reports.status(clients,epoch.value,range,now);
 }catch{return 'blocked-contexts';}
 finally{db.close();}
}
