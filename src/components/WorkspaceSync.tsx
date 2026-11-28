import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {NormalRecord} from '../core/storage/schema';
import {SyncAccount} from './SyncAccount';
import {SyncConflictReview} from './SyncConflictReview';
import type {ConflictChoice,ConflictPreview,ReviewConflict} from '../core/sync/conflict-review';
import {SyncSettings} from './SyncSettings';
type Queue=Awaited<ReturnType<LocalWorkspace['syncQueue']>>;
export function WorkspaceSync({workspace,selected,onChanged}:{workspace:LocalWorkspace;selected:NormalRecord|null;onChanged?:()=>Promise<void>}){
 const [busy,setBusy]=useState(false),[outcome,setOutcome]=useState<'selected'|'cancelled'|'collision'|'unavailable'|null>(null),[status,setStatus]=useState('');
 const [actions,setActions]=useState<Awaited<ReturnType<LocalWorkspace['pendingSyncActions']>>>([]);
 const [queue,setQueue]=useState<Queue>([]),[retention,setRetention]=useState<{secret:string;envelope:string}|null>(null);
 const [conflict,setConflict]=useState<ConflictPreview|null>(null);
 const conflictChoice=useRef<((value:ConflictChoice|null)=>void)|null>(null);
 const reviewConflict:ReviewConflict=(preview,signal)=>new Promise(resolve=>{
  if(signal.aborted){resolve(null);return;}
  const finish=(value:ConflictChoice|null)=>{
   signal.removeEventListener('abort',cancel);conflictChoice.current=null;setConflict(null);resolve(value);
  };
  const cancel=()=>finish(null);
  conflictChoice.current=finish;signal.addEventListener('abort',cancel,{once:true});setConflict(preview);
 });
 const retain=useRef<((value:boolean)=>void)|null>(null);
 const [,refresh]=useState(0);
 useEffect(()=>{
  const unsubscribe=workspace.syncSubscribe(()=>{
   if(!workspace.syncSelected){conflictChoice.current?.(null);retain.current?.(false);retain.current=null;setRetention(null);setQueue([]);setActions([]);}
   refresh(n=>n+1);
  });
  return()=>{unsubscribe();conflictChoice.current?.(null);retain.current?.(false);retain.current=null;};
 },[workspace]);
 const run=async(action:()=>Promise<void>)=>{setBusy(true);setStatus('');try{await action();}catch{setStatus('Sync refused or unavailable. Local records were preserved.');}finally{setBusy(false);}};
 const tiers=workspace.syncTiers;
 return <>
  <SyncAccount enabled={workspace.syncEnabled} selected={workspace.syncSelected} pending={busy} outcome={outcome}
   onSelect={()=>run(async()=>{setOutcome(await workspace.connectSync(true));setQueue(await workspace.syncQueue());setActions(await workspace.pendingSyncActions());})}
   onDisconnect={()=>run(async()=>{retain.current?.(false);setRetention(null);await workspace.disconnectSync();setQueue([]);setOutcome(null);})}/>
  <SyncSettings releaseVerified={workspace.syncEnabled&&workspace.syncSelected} normal={tiers.normal} vault={tiers.vault} busy={busy}
   onChange={(tier,enabled)=>void run(async()=>{if(!window.confirm(enabled?'Explicitly enable encrypted sync for this tier?':'Revoke this tier locally? Remote copies require a separate confirmed action.'))return;
    await workspace.optInSync(tier,enabled,true);setQueue(await workspace.syncQueue());setActions(await workspace.pendingSyncActions());})}/>
  {workspace.syncSelected&&<section aria-label="Sync operations">
   <button type="button" disabled={busy||!tiers.normal} onClick={()=>void run(async()=>{
    await workspace.setupNormalSync(material=>new Promise<boolean>(resolve=>{
     retain.current=resolve;setRetention({secret:material.secret,envelope:JSON.stringify(material.envelope)});
    }));setStatus('Recovery material retained and local key initialized.');
   })}>Create Normal recovery key</button>
   {retention&&<div role="dialog" aria-label="Retain recovery material">
    <p>Save both values securely and separately from this device. Do not share them or upload them. Losing the recovery material may make remote ciphertext unrecoverable.</p>
    <label>Recovery secret<textarea readOnly value={retention.secret}/></label><label>Local wrapped key<textarea readOnly value={retention.envelope}/></label>
    <button type="button" onClick={()=>{retain.current?.(true);retain.current=null;setRetention(null);}}>I retained both values</button>
    <button type="button" onClick={()=>{retain.current?.(false);retain.current=null;setRetention(null);}}>Cancel key creation</button>
   </div>}
   {selected&&['note','chat'].includes(selected.metadata.kind)&&<form onSubmit={e=>{
    e.preventDefault();const data=new FormData(e.currentTarget),secret=String(data.get('secret')??'');e.currentTarget.reset();
    if(!window.confirm('Stage this exact revision for encrypted sync? A new account review is required before upload.'))return;
    void run(async()=>{await workspace.stageNormalSync(selected.metadata.id,selected.metadata.revision,secret,true);await onChanged?.();setStatus('Encrypted revision staged. Reconnect and opt in before dispatch.');setQueue(await workspace.syncQueue());setActions(await workspace.pendingSyncActions());});
   }}><label>Normal recovery secret<input type="password" name="secret" autoComplete="off" required disabled={busy||!tiers.normal}/></label>
    <button disabled={busy||!tiers.normal}>Stage selected Normal record</button></form>}
   <button type="button" disabled={busy} onClick={()=>void run(async()=>setQueue(await workspace.syncQueue()))}>Refresh encrypted queue</button>
   {conflict&&<SyncConflictReview preview={conflict} onChoose={choice=>conflictChoice.current?.(choice)}/>}
   <ul>{queue.map(row=><li key={row.id}>{row.tier} revision {row.revision}: {row.state}
    {row.needsReview&&['pending','uncertain'].includes(row.state)&&<span> — fresh review required</span>}
    {row.state==='conflict'&&<form onSubmit={event=>{
     event.preventDefault();const form=event.currentTarget,secret=String(new FormData(form).get('secret')??'');form.reset();
     if(!window.confirm('Read the current and conflicting encrypted revisions for explicit review?'))return;
     void run(async()=>{await workspace.resolveSyncConflict(row.id,secret,reviewConflict,true);await onChanged?.();
      setStatus('Conflict resolution staged. Reconnect and review before dispatch.');setQueue(await workspace.syncQueue());});
    }}>
     {row.tier==='NORMAL'?<label>Normal recovery secret<input type="password" name="secret" autoComplete="off" required disabled={busy}/></label>:<p>Unlock Vault to review the conflict.</p>}
     <button disabled={busy||!(row.tier==='NORMAL'?tiers.normal:tiers.vault)}>Review encrypted conflict</button>
    </form>}
    {(row.state==='pending'||row.state==='uncertain')&&<form onSubmit={event=>{
     event.preventDefault();const form=event.currentTarget,secret=String(new FormData(form).get('secret')??'');form.reset();
     if(!window.confirm(row.state==='uncertain'?'Check the existing server receipt only? An absent receipt does not authorize replay.':'Review the current canonical revision and send this exact encrypted operation?'))return;
     void run(async()=>{const result=await workspace.dispatchSync(row.id,true,secret);
      setStatus(result==='uncertain'?'Delivery remains uncertain. No automatic replay.':result==='confirmed'?'Encrypted operation confirmed.':result==='conflict'?'Conflict retained; no local overwrite.':'Encrypted operation remains pending.');
      setQueue(await workspace.syncQueue());setActions(await workspace.pendingSyncActions());});
    }}>
     {row.tier==='NORMAL'?<label>Normal recovery secret<input type="password" name="secret" autoComplete="off" required disabled={busy||!tiers.normal}/></label>:
      <p>Unlock Vault before reviewing this operation.</p>}
     <button disabled={busy||!(row.tier==='NORMAL'?tiers.normal:tiers.vault)||(row.state==='pending'&&row.attempts>=5)}>
      {row.state==='uncertain'?'Check receipt':'Review and send encrypted revision'}</button>
    </form>}</li>)}</ul>
   <button type="button" disabled={busy} onClick={()=>void run(async()=>setActions(await workspace.pendingSyncActions()))}>Refresh pending remote actions</button>
   <ul>{actions.map(action=><li key={action.id}>{action.tier} — {action.kind==='revoke'?'Remote revocation pending':'Remote cleanup pending'}
    <button type="button" disabled={busy} onClick={()=>void run(async()=>{
     if(!window.confirm('Apply this separately authorized remote action? Local revocation stays in effect.'))return;
     const result=await (action.kind==='revoke'?workspace.applyRemoteRevocation(action.id,true):workspace.cleanupRemote(action.id,true));
     setStatus(result==='complete'?'Remote action acknowledged.':'Remote action remains pending.');setActions(await workspace.pendingSyncActions());
    })}>Apply remote action</button></li>)}</ul>
   <form onSubmit={e=>{
    e.preventDefault();const data=new FormData(e.currentTarget),id=String(data.get('cleanup')??'');
    if(!window.confirm('Authorize remote cleanup for this pending intent? Previous copies outside this service cannot be erased.'))return;
    void run(async()=>{setStatus(await workspace.cleanupRemote(id,true)==='complete'?'Remote deletion acknowledged.':'Remote cleanup remains pending.');});
   }}><label>Remote cleanup intent ID<input name="cleanup" required disabled={busy}/></label><button disabled={busy}>Run bounded cleanup</button></form>
   <form onSubmit={e=>{
    e.preventDefault();const data=new FormData(e.currentTarget),tier=data.get('tier')==='VAULT'?'VAULT':'NORMAL',
     wrapper=String(data.get('envelope')??''),password=String(data.get('password')??''),after=null;e.currentTarget.reset();
    void run(async()=>{
     if(!window.confirm('Read and verify the entire bounded remote snapshot? Nothing is uploaded.'))return;
     const result=await workspace.recoverRemoteSync(tier,JSON.parse(wrapper),password,after,true,async(records,tombstones,conflicts)=>
      conflicts===0&&window.confirm('Recover '+records+' records and '+tombstones+' tombstones locally? Existing records are preserved.'));
     await onChanged?.();setStatus('Recovered '+result.count+' records and '+result.tombstones+' deletion markers. Local recovery complete.');
    });
   }}><h3>Read-only remote recovery</h3><p>Use your local wrapped key and its secret/password. Vault recovery requires an unlocked destination Vault. Imported writer keys are never installed.</p>
    <label>Tier<select name="tier"><option value="NORMAL">Normal</option><option value="VAULT">Vault</option></select></label>
    <label>Local wrapped key<textarea name="envelope" required maxLength={8192} disabled={busy}/></label>
    <label>Recovery secret or Vault password<input type="password" name="password" autoComplete="off" required disabled={busy}/></label>
    <button disabled={busy}>Recover complete bounded server snapshot</button>
   </form>
  </section>}
  {status&&<p role="status">{status}</p>}
 </>;
}
