interface Props {
  usage:number|null; quota:number|null; persisted:boolean; recoveryEnabled:boolean;
  onRequestPersistence():Promise<void>; onBackup?:()=>Promise<void>; onRestore(file:File):Promise<void>;
}
export function StorageDashboard({usage,quota,persisted,recoveryEnabled,onRequestPersistence,onBackup,onRestore}:Props){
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
    <p>Local removal does not delete remote copies or earlier backups.</p>
  </section>;
}
