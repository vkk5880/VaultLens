import type {ActivitySummary} from '../core/storage/storage-management';
interface Props {
  usage:number|null; quota:number|null; persisted:boolean; recoveryEnabled:boolean;
  activity?:readonly ActivitySummary[]; onActivity?:()=>Promise<void>; onRemoveListed?:()=>Promise<void>;
  onRequestPersistence():Promise<void>; onBackup?:()=>Promise<void>; onRestore(file:File):Promise<void>;
}
export function StorageDashboard({usage,quota,persisted,recoveryEnabled,onRequestPersistence,onBackup,onRestore,activity,onActivity,onRemoveListed}:Props){
  const size=(value:number|null)=>value===null?'Unavailable':Math.round(value/1024/1024)+' MiB';
  return <section aria-label="Storage and recovery">
    <h2>Storage and recovery</h2>
    <p>Browser storage: {size(usage)} used of approximately {size(quota)}.</p>
    <p>{persisted?'Persistent storage granted.':'Storage may be evicted.'} Clearing browser data can permanently remove local records.</p>
    <button type="button" onClick={()=>{void onRequestPersistence().catch(()=>{});}}>Request persistent storage</button>
    <button type="button" disabled={!recoveryEnabled||!onBackup} onClick={()=>{void onBackup?.().catch(()=>{});}}>Export encrypted backup</button>
    <label>Restore encrypted backup<input type="file" disabled={!recoveryEnabled} accept=".vlbak,application/octet-stream"
      onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void onRestore(file).catch(()=>{});}}/></label>
    {!recoveryEnabled&&<p>Portable recovery is disabled until its policy and restore checks pass.</p>}
    <p>Make an encrypted backup before destructive changes. Private browsing or browser eviction may make storage temporary. Earlier backups retain their original contents.</p>
    <button type="button" disabled={!onRemoveListed} onClick={()=>{void onRemoveListed?.().catch(()=>{});}}>Remove listed local Normal records</button>
    <p>Use the unlocked Vault drawer to remove protected records. To wipe all site data, use browser site settings after backing up and resolving any remote cleanup. Local removal does not delete remote copies or earlier backups.</p>
    <button type="button" disabled={!onActivity} onClick={()=>{void onActivity?.().catch(()=>{});}}>Refresh privacy activity</button>
    {activity&&<section aria-label="Recent privacy activity">{activity.length===0?<p>No activity available.</p>:<ul>{activity.map((row,i)=><li key={i}>{new Date(row.timestamp).toLocaleString()}: {row.outcome}</li>)}</ul>}</section>}
  </section>;
}
