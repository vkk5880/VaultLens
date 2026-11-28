import { DEVICE_ONLY,POLICY_EPOCH,readExistingSettings } from '../core/storage/db';
import { UpdateContextRegistry } from './update-coordinator';
import type { UpdateStatus } from './update-coordinator';

const reports=new UpdateContextRegistry();
/** Read existing settings without opening a migration or creating any update authority. */
export async function workerUpdateStatus(clientId:string,raw:unknown,clients:readonly {id:string;type:string}[],
 range:Readonly<{min:number;max:number}>):Promise<UpdateStatus>{
 try{
  const rows=await readExistingSettings([DEVICE_ONLY,POLICY_EPOCH]);
  if(!rows)return 'blocked-contexts';
  const [strict,epoch]=rows;
  if(strict?.value!==true||typeof epoch?.value!=='number'||!Number.isSafeInteger(epoch.value)||epoch.value<0)return 'blocked-contexts';
  const now=Date.now();
  // Prune expired entries before accepting another context.
  reports.status(clients,epoch.value,range,now);
  if(!clients.some(c=>c.id===clientId&&c.type==='window')||!reports.report(clientId,raw,epoch.value,now))return 'blocked-contexts';
  return reports.status(clients,epoch.value,range,now);
 }catch{return 'blocked-contexts';}
}
