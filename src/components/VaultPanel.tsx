import {useEffect,useState,useSyncExternalStore} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {VaultWorkspace} from '../core/knowledge/vault-workspace';
import {VaultDrawer} from './VaultDrawer';
import {VaultRecords} from './VaultRecords';

export function VaultPanel({workspace,onChanged,onLock}:{workspace:LocalWorkspace;onChanged?:()=>Promise<void>;onLock?:()=>void}){
 const [vault,setVault]=useState<VaultWorkspace|null>(null),[unavailable,setUnavailable]=useState(false);
 useEffect(()=>{
  let active=true;
  void workspace.openVault().then(v=>{if(active)setVault(v);}).catch(()=>{if(active)setUnavailable(true);});
  return()=>{active=false;};
 },[workspace]);
 if(!vault)return <section aria-label="Vault"><h2>Vault</h2><p>{unavailable?'Secure Vault unavailable.':'Opening Vault…'}</p></section>;
 return <ConnectedVault vault={vault} workspace={workspace} {...(onChanged?{onChanged}:{})} {...(onLock?{onLock}:{})}/>;
}
function ConnectedVault({vault,workspace,onChanged,onLock}:{vault:VaultWorkspace;workspace:LocalWorkspace;onChanged?:()=>Promise<void>;onLock?:()=>void}){
 const view=useSyncExternalStore(vault.subscribe,vault.snapshot,vault.snapshot);
 const [transition,setTransition]=useState('');
 useEffect(()=>{setTransition('');if(!view.unlocked)onLock?.();},[view.generation,view.unlocked,onLock]);
 return <VaultDrawer configured={view.configured} unlocked={view.unlocked} pending={view.pending}
  onUnlock={(password,setup)=>vault.unlock(password,setup)} onLock={()=>vault.lock()}>
  {view.unlocked&&<VaultRecords key={view.generation} vault={vault} moveEnabled={workspace.vaultMovesEnabled} syncEnabled={workspace.syncEnabled}
   onSync={async(id,rev)=>{await workspace.stageVaultSync(id,rev,true);}}
   onReverse={async(id,rev)=>{const result=await workspace.moveToNormal(id,rev,true);await onChanged?.();setTransition(result.cleanup==='cleaned'?'Moved to Normal storage; cleanup complete.':'Move committed; cleanup remains pending.');}}
   onResume={async()=>{const result=await workspace.resumeVaultMoves();await onChanged?.();setTransition(result.remaining?`${result.remaining} Vault transitions remain pending.`:'No pending Vault transitions.');}}/>}
  {view.unlocked&&transition&&<p role="status">{transition}</p>}
 </VaultDrawer>;
}
