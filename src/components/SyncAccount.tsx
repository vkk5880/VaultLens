interface Props{
  enabled:boolean; selected:boolean; pending:boolean; outcome:'selected'|'cancelled'|'collision'|'unavailable'|null;
  onSelect():Promise<void>; onDisconnect():Promise<void>;
}
export function SyncAccount({enabled,selected,pending,outcome,onSelect,onDisconnect}:Props){
  return <section aria-label="Optional sync account">
    <h2>Optional sync account</h2>
    <p>Local use does not require an account. Signing in never opts in to record upload.</p>
    {!selected?<button type="button" disabled={!enabled||pending} onClick={()=>{void onSelect().catch(()=>{});}}>
      Select Google account</button>:<button type="button" disabled={pending} onClick={()=>{void onDisconnect().catch(()=>{});}}>
      Disconnect account</button>}
    {outcome==='collision'&&<p role="alert">Account collision. Neither account was merged or migrated.</p>}
    {outcome==='cancelled'&&<p role="status">Account selection cancelled.</p>}
    {outcome==='unavailable'&&<p role="status">Account selection unavailable.</p>}
    {!enabled&&<p>Online account selection is disabled until the sync release gate passes.</p>}
  </section>;
}
