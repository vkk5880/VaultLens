import { useState } from 'react';
import type { FormEvent, ReactNode } from 'react';

interface VaultDrawerProps {
  configured:boolean; unlocked:boolean; pending:boolean;
  onUnlock(password:string,setup:boolean):Promise<void>;
  onLock():Promise<void>;
  children?:ReactNode;
}
export function VaultDrawer({configured,unlocked,pending,onUnlock,onLock,children}:VaultDrawerProps){
  const [password,setPassword]=useState('');
  const [confirm,setConfirm]=useState('');
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(false);
  const submit=async(event:FormEvent<HTMLFormElement>)=>{
    event.preventDefault();setError(false);
    if(!configured&&password!==confirm){setError(true);return;}
    const value=password;setPassword('');setConfirm('');setBusy(true);
    try{await onUnlock(value,!configured);}catch{setError(true);}finally{setBusy(false);}
  };
  return <section aria-label="Vault">
    <h2>Vault</h2>
    {unlocked&&!pending?<><button type="button" onClick={()=>{void onLock().catch(()=>setError(true));}}>Lock Vault</button>{children}</>:
    <form onSubmit={event=>{void submit(event);}}>
      <p>{configured?'Vault locked.':'Create a password-protected Vault.'}</p>
      <label>Password<input type="password" autoComplete={configured?'current-password':'new-password'} value={password}
        onChange={e=>setPassword(e.target.value)} required disabled={busy||pending}/></label>
      {!configured&&<label>Confirm password<input type="password" autoComplete="new-password" value={confirm}
        onChange={e=>setConfirm(e.target.value)} required disabled={busy||pending}/></label>}
      <p>Use a long passphrase. A forgotten password cannot be recovered without valid recovery material.</p>
      <button disabled={busy||pending} type="submit">{configured?'Unlock':'Create Vault'}</button>
    </form>}
    {error&&<p role="alert">Vault operation could not be completed.</p>}
  </section>;
}
