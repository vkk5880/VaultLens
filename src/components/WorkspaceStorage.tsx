import {useEffect,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import {BackupPanel} from './BackupPanel';
import {StorageDashboard} from './StorageDashboard';

export function WorkspaceStorage({workspace,onChanged}:{workspace:LocalWorkspace;onChanged:()=>Promise<void>}){
 const [usage,setUsage]=useState<number|null>(null),[quota,setQuota]=useState<number|null>(null);
 const [persisted,setPersisted]=useState(false),[status,setStatus]=useState('');
 const [activity,setActivity]=useState<Awaited<ReturnType<LocalWorkspace['storageActivity']>>|undefined>();
 const [showBackup,setShowBackup]=useState(false);
 const [file,setFile]=useState<File|null>(null),[busy,setBusy]=useState(false);
 useEffect(()=>{
  let active=true;
  void Promise.all([navigator.storage.estimate(),navigator.storage.persisted()]).then(([estimate,granted])=>{
   if(active){setUsage(estimate.usage??null);setQuota(estimate.quota??null);setPersisted(granted);}
  }).catch(()=>{});return()=>{active=false;};
 },[workspace]);
 return <>
  <StorageDashboard usage={usage} quota={quota} persisted={persisted} recoveryEnabled={workspace.recoveryEnabled&&!busy}
   onRequestPersistence={async()=>{try{setPersisted(await navigator.storage.persist());}catch{setStatus('Persistence request unavailable.');}}}
   {...(activity===undefined?{}:{activity})}
   {...(busy?{}:{onActivity:async()=>{try{setActivity(await workspace.storageActivity());}catch{setActivity(undefined);setStatus('Privacy activity unavailable.');}}})}
   {...(busy||showBackup||workspace.onlineAllowed?{}:{onRemoveListed:async()=>{
    setBusy(true);
    try{const result=await workspace.removeListedNormal(async count=>window.confirm('Remove '+count+' listed Normal records locally? Vault data, remote copies and earlier backups are not deleted by this action.'));
     await onChanged();setStatus('Local removals: '+result.removed+'. Cleanup pending: '+result.pending+'. Not removed or changed: '+result.failed+'.');
    }catch{setStatus('Local removal refused or unavailable.');}finally{setBusy(false);}
   }})}
   onBackup={async()=>{setShowBackup(true);setStatus('');}}
   onRestore={async selected=>{setFile(selected);setStatus('');}}/>
  {showBackup&&<BackupPanel workspace={workspace} onClose={()=>setShowBackup(false)}/>}
  {file&&<form onSubmit={event=>{
   event.preventDefault();if(busy)return;
   const data=new FormData(event.currentTarget),password=String(data.get('backup-password')??''),source=String(data.get('source-password')??'');
   event.currentTarget.reset();setBusy(true);setStatus('Authenticating backup…');
   void workspace.restoreBackup(file,password,source,async(count,conflicts)=>conflicts===0&&window.confirm('Restore '+count+' records or deletion markers locally? Existing records will not be overwritten.'))
    .then(async result=>{setFile(null);await onChanged();setStatus('Restored '+result.count+' local records and '+result.tombstones+' deletion markers.');})
    .catch(()=>setStatus('Restore refused: invalid backup, locked Vault, conflict, or unavailable recovery.'))
    .finally(()=>setBusy(false));
  }}>
   <label>Backup password<input name="backup-password" type="password" autoComplete="off" required disabled={busy}/></label>
   <label>Source Vault password (Vault backups only)<input name="source-password" type="password" autoComplete="off" disabled={busy}/></label>
   <button disabled={busy}>Verify and restore</button><button type="button" disabled={busy} onClick={()=>setFile(null)}>Cancel</button>
  </form>}
  {status&&<p role="status">{status}</p>}
 </>;
}
