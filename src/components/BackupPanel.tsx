import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
type Tier='NORMAL'|'VAULT';
type Item=Awaited<ReturnType<LocalWorkspace['backupCandidates']>>[number];
export function BackupPanel({workspace,onClose}:{workspace:LocalWorkspace;onClose:()=>void}){
 const [tier,setTier]=useState<Tier>('NORMAL'),[items,setItems]=useState<Item[]>([]),[selected,setSelected]=useState<string[]>([]);
 const [history,setHistory]=useState(false),[secrets,setSecrets]=useState(false),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const generation=useRef(0);
 useEffect(()=>{
  let disposed=false,unsubscribe:(()=>void)|undefined;
  const clear=()=>{generation.current++;setItems([]);setSelected([]);setSecrets(false);};
  const unsubSync=workspace.syncSubscribe(clear);
  void workspace.openVault().then(vault=>{if(!disposed)unsubscribe=vault.subscribe(clear);}).catch(()=>{});
  return()=>{disposed=true;generation.current++;unsubscribe?.();unsubSync();void workspace.endBackupSession().catch(()=>{});};
 },[workspace]);
 const run=async(action:()=>Promise<void>)=>{setBusy(true);setStatus('');try{await action();}catch{setStatus('Backup unavailable, locked, or permission denied.');}finally{setBusy(false);}};
 return <section aria-label="Encrypted backup selection">
  <h3>Portable encrypted backup</h3>
  <p>Only explicitly permitted records and eligible deletion markers are available. Select all exact source records for derived content. History and secrets require separate approval. Device Only must be explicitly paused for export.</p>
  <button type="button" disabled={busy} onClick={()=>void run(async()=>{
   if(!window.confirm('Pause Device Only for this explicitly authorized backup session? No account is required.'))return;
   await workspace.beginBackupSession(true);setItems([]);setSelected([]);setStatus('Backup session ready. Unlock Vault again if needed.');
  })}>Start backup session</button>
  <label>Storage tier<select value={tier} disabled={busy} onChange={e=>{setTier(e.target.value==='VAULT'?'VAULT':'NORMAL');setItems([]);setSelected([]);setSecrets(false);}}>
   <option value="NORMAL">Normal</option><option value="VAULT">Vault</option>
  </select></label>
  <button type="button" disabled={busy} onClick={()=>void run(async()=>{const ticket=++generation.current,rows=await workspace.backupCandidates(tier);if(ticket===generation.current){setItems(rows);setSelected([]);}})}>Load eligible selection</button>
  {items.map(item=><label key={item.id}><input type="checkbox" checked={selected.includes(item.id)} disabled={busy||(item.kind==='secret'&&!secrets)}
   onChange={e=>setSelected(before=>e.target.checked?[...before,item.id]:before.filter(id=>id!==item.id))}/>{item.title||'Untitled'} ({item.kind}, revision {item.revision})</label>)}
  <label><input type="checkbox" checked={history} disabled={busy} onChange={e=>setHistory(e.target.checked)}/>Include authorized revision history</label>
  {tier==='VAULT'&&<label><input type="checkbox" checked={secrets} disabled={busy} onChange={e=>{setSecrets(e.target.checked);if(!e.target.checked)setSelected(before=>before.filter(id=>items.find(item=>item.id===id)?.kind!=='secret'));}}/>Separately authorize encrypted secret backup</label>}
  <form onSubmit={e=>{
   e.preventDefault();if(busy||!selected.length)return;
   const form=e.currentTarget,data=new FormData(form),password=String(data.get('password')??'');form.reset();
   if(!window.confirm('Export the selected exact records and deletion markers as an encrypted backup? Keep this password and the backup safely.'))return;
   void run(async()=>{const selection=items.filter(item=>selected.includes(item.id)).map(({id,revision})=>({id,revision}));if(selection.length!==selected.length)throw new Error('STALE_OPERATION');await workspace.exportBackup(tier,selection,password,secrets,history,true);setStatus('Encrypted backup export requested.');});
  }}>
   <label>Backup password<input name="password" type="password" autoComplete="new-password" required disabled={busy}/></label>
   <button disabled={busy||!selected.length}>Export selected records</button>
  </form>
  <button type="button" disabled={busy} onClick={()=>void run(async()=>{await workspace.endBackupSession();onClose();})}>Close and return to Device Only</button>
  <p role="status">{status}</p>
 </section>;
}
