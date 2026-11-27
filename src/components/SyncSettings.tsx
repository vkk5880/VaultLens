interface Props{
 releaseVerified:boolean;normal:boolean;vault:boolean;busy:boolean;onChange:(tier:'NORMAL'|'VAULT',enabled:boolean)=>void;
}
export function SyncSettings({releaseVerified,normal,vault,busy,onChange}:Props){
 return <section aria-label="Encrypted sync">
  <h2>Encrypted sync</h2>
  <p>Sync is optional. Each tier requires separate permission. Local storage remains available when sync is off.</p>
  {!releaseVerified&&<p role="status">Sync unavailable until recovery and security verification passes.</p>}
  <label><input type="checkbox" checked={normal} disabled={!releaseVerified||busy}
   onChange={e=>onChange('NORMAL',e.currentTarget.checked)}/>Normal chats and notes</label>
  <label><input type="checkbox" checked={vault} disabled={!releaseVerified||busy}
   onChange={e=>onChange('VAULT',e.currentTarget.checked)}/>Vault chats and notes</label>
  <p>Attachments remain on this device. Disabling sync is not confirmation of remote deletion.</p>
 </section>;
}
