interface Props{
  locked:boolean; enabled:boolean; pending:boolean; onMove():Promise<void>; remoteCleanupPending:boolean;
}
export function ChatPrivacyAction({locked,enabled,pending,onMove,remoteCleanupPending}:Props){
  return <div>
    <span>{locked?'Vault locked':'Vault'}</span>
    <button type="button" disabled={locked||!enabled||pending}
      onClick={()=>{if(window.confirm('Move this chat into the encrypted Vault?'))void onMove().catch(()=>{});}}>
      {pending?'Move pending':'Move to Vault'}
    </button>
    {remoteCleanupPending&&<p role="status">Remote cleanup pending; previous copies are not yet confirmed deleted.</p>}
    {!enabled&&<p>Vault moves are unavailable until storage cleanup is verified.</p>}
  </div>;
}
