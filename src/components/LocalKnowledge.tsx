import {useCallback,useEffect,useRef,useState} from 'react';
import type {NormalRecord} from '../core/storage/schema';
import type {WorkspaceRelease} from '../core/knowledge/local-workspace';
import {LocalWorkspace} from '../core/knowledge/local-workspace';
import {ChatPrivacyAction} from './ChatPrivacyAction';
import {WorkspaceSync} from './WorkspaceSync';
import {WorkspaceStorage} from './WorkspaceStorage';
import {VaultPanel} from './VaultPanel';
import {Settings} from './Settings';
import {PrivacyActivity} from './PrivacyActivity';
import {KnowledgeBrowser,browserQuery,defaultBrowserFilters} from './KnowledgeBrowser';
import type {BrowserFilters} from './KnowledgeBrowser';
import {ChatSidebar} from './ChatSidebar';
import {OfflineSetup} from './OfflineSetup';
import {KnowledgeCapture} from './KnowledgeCapture';
import {LocalRecordEditor} from './LocalRecordEditor';
import {AttachmentPanel} from './AttachmentPanel';
import {LocalChat} from './LocalChat';
import {LocalRecordPolicy} from './LocalRecordPolicy';
import {LocalSearchResults,matchesSearchRevision} from './LocalSearchResults';
import type {LocalSearchView,LocalSearchHit} from './LocalSearchResults';

export function LocalKnowledge({release,transitionVerified,recoveryVerified}:{release?:WorkspaceRelease;transitionVerified?:()=>boolean;recoveryVerified?:()=>boolean}={}){
 const [workspace,setWorkspace]=useState<LocalWorkspace|null>(null);
 const [records,setRecords]=useState<NormalRecord[]>([]);
 const [selected,setSelected]=useState<string|null>(null),[status,setStatus]=useState('Opening local storage…');
 const [view,setView]=useState<'all'|'chat'|'note'>('all');
 const [filters,setFilters]=useState<BrowserFilters>(defaultBrowserFilters);
 const [query,setQuery]=useState(''),[searchView,setSearchView]=useState<LocalSearchView|null>(null);
 const [vaultLockEpoch,setVaultLockEpoch]=useState(0);
 const onVaultLock=useCallback(()=>setVaultLockEpoch(n=>n+1),[]);
 const current=useRef<LocalWorkspace|null>(null),generation=useRef(0),searchGeneration=useRef(0);
 const selectedRef=useRef<string|null>(null);
 const selectRecord=useCallback((id:string|null)=>{selectedRef.current=id;setSelected(id);},[]);
 const refresh=useCallback(async()=>{
  const w=current.current;if(!w)return;
  const ticket=++generation.current;searchGeneration.current++;setSearchView(null);
  try{
   const result=await w.list();if(ticket!==generation.current||current.current!==w)return;
   const selectedId=selectedRef.current;
   let additional=result.partial&&selectedId&&!result.records.some(r=>r.metadata.id===selectedId)?await w.read(selectedId):null;
   if(ticket!==generation.current||current.current!==w)return;
   // The user can select a different record while the bounded list is loading.
   const latestSelection=selectedRef.current;
   if(result.partial&&latestSelection&&latestSelection!==selectedId&&!result.records.some(r=>r.metadata.id===latestSelection)){
    additional=await w.read(latestSelection);
    if(ticket!==generation.current||current.current!==w)return;
   }
   const next=additional?[...result.records,additional]:result.records;
   setRecords(next);
   if(selectedRef.current&&!next.some(row=>row.metadata.id===selectedRef.current))selectRecord(null);
   setStatus(result.partial?'Showing a bounded subset of saved records.':'Local storage ready.');
  }
  catch{if(ticket===generation.current&&current.current===w){setRecords([]);selectRecord(null);setStatus('Storage unavailable or changed. Reload to retry.');}}
 },[selectRecord]);
 useEffect(()=>{
  let disposed=false;let opened:LocalWorkspace|null=null;
  setWorkspace(null);setRecords([]);selectRecord(null);setSearchView(null);
  void LocalWorkspace.open(()=>{if(!disposed){searchGeneration.current++;setSearchView(null);setRecords([]);selectRecord(null);void refresh();}},()=>{if(!disposed)setStatus('Close other VaultLens tabs to finish the database upgrade.');},async(from,to)=>!disposed&&window.confirm('Upgrade local database from version '+from+' to '+to+'? Device Only is on; a recovery export is not authorized in this mode. Cancel to keep the existing database.'),undefined,transitionVerified,recoveryVerified,release)
   .then(w=>{if(disposed){w.close();return;}opened=w;current.current=w;setWorkspace(w);void refresh();
    void w.recoverStartup().then(async result=>{if(!disposed){await refresh();if(!disposed&&(result.cleanupPending||result.blobPending||result.indexPartial))setStatus('Local recovery has pending work.');}}).catch(()=>{if(!disposed)setStatus('Some local recovery work is pending.');});})
   .catch(()=>{if(!disposed)setStatus('Local storage unavailable. No records were changed.');});
  return()=>{disposed=true;generation.current++;searchGeneration.current++;opened?.close();if(current.current===opened)current.current=null;};
 },[refresh,release,transitionVerified,recoveryVerified,selectRecord]);
 const item=records.find(r=>r.metadata.id===selected);
 const itemId=item?.metadata.id,itemRevision=item?.metadata.revision;
 const [privacy,setPrivacy]=useState<{id:string;revision:number;locked:boolean;pending:boolean;remoteCleanupPending:boolean}|null>(null);
 const [moving,setMoving]=useState(false);
 const moveLease=useRef(false);
 useEffect(()=>{
  setPrivacy(null);if(!workspace||!itemId||itemRevision===undefined)return;
  let active=true,reading=false;
  const inspect=async()=>{
   if(reading)return;reading=true;
   try{const state=await workspace.recordPrivacyStatus(itemId,itemRevision);if(active)setPrivacy({id:itemId,revision:itemRevision,...state});}
   catch{if(active){setPrivacy(null);void refresh();}}
   finally{reading=false;}
  };
  void inspect();const timer=window.setInterval(()=>void inspect(),1000);
  return()=>{active=false;window.clearInterval(timer);};
 },[workspace,itemId,itemRevision,refresh]);
 const selectedPrivacy=privacy?.id===itemId&&privacy?.revision===itemRevision?privacy:null;
 async function search(){
  if(!workspace||current.current!==workspace)return;
  const ticket=++searchGeneration.current;setSearchView(null);selectRecord(null);
  try{const result=await workspace.search(browserQuery(query,filters));if(ticket!==searchGeneration.current||current.current!==workspace)return;
   setSearchView(result);setStatus(result.status==='partial'?'Partial search results.':result.status==='no-match'?'No matching records.':'Local search results.');}
  catch{if(ticket===searchGeneration.current&&current.current===workspace)setStatus('Search unavailable.');}
 }
 async function openSearchHit(hit:LocalSearchHit){
  if(!workspace||current.current!==workspace)return;
  const ticket=++searchGeneration.current;selectRecord(null);
  try{
   const record=await workspace.read(hit.id);
   if(ticket!==searchGeneration.current||current.current!==workspace)return;
   if(!record||!matchesSearchRevision(hit,record)){
    setSearchView(null);setStatus('Record changed. Search again.');return;
   }
   setRecords(previous=>[...previous.filter(r=>r.metadata.id!==hit.id),record]);
   selectRecord(hit.id);
  }catch{if(ticket===searchGeneration.current&&current.current===workspace){setSearchView(null);setStatus('Record unavailable. Search again.');}}
 }
 return <section aria-label="Local knowledge">
  <p role="status">{status}</p>
  {workspace&&<>
   <nav aria-label="Workspace sections"><a href="#workspace-chats">Chats</a> · <a href="#workspace-knowledge">Knowledge</a> · <a href="#workspace-vault">Vault</a> · <a href="#workspace-notes">Notes</a> · <a href="#workspace-settings">Settings</a></nav>
   <section id="workspace-chats"><h2>Ask anything</h2><button type="button" onClick={()=>void workspace.newChat('New chat').then(async r=>{await refresh();if(current.current===workspace){selectRecord(r.id);setView('chat');}}).catch(()=>setStatus('Unable to create chat.'))}>Start a chat</button><ChatSidebar records={records} selected={selected} onSelect={selectRecord}/></section>
   <section id="workspace-vault"><VaultPanel workspace={workspace} onChanged={refresh} onLock={onVaultLock}/></section>
   <section id="workspace-settings"><Settings workspace={workspace}/><OfflineSetup workspace={workspace}/><WorkspaceStorage workspace={workspace} onChanged={refresh}/><WorkspaceSync workspace={workspace} selected={item??null} onChanged={refresh}/><PrivacyActivity workspace={workspace}/></section>
   <h2 id="workspace-knowledge">Knowledge</h2>
   <KnowledgeCapture onCapture={async input=>{const result=await workspace.capture(input);await refresh();if(result.index!=='READY')setStatus('Saved locally. Indexing pending.');}}/>
   <KnowledgeBrowser query={query} filters={filters} onQuery={value=>{searchGeneration.current++;setSearchView(null);setQuery(value);}} onFilters={value=>{searchGeneration.current++;setSearchView(null);selectRecord(null);setFilters(value);}} onSearch={()=>void search()} onReset={()=>{setQuery('');setFilters(defaultBrowserFilters);void refresh();}}/>
   <button type="button" onClick={()=>void workspace.recoverCleanup().then(async result=>{await refresh();setStatus(result.pending?'Local cleanup still pending ('+result.pending+').':'Local cleanup recovered.');}).catch(()=>setStatus('Cleanup unavailable.'))}>Resume local cleanup</button>
   <button type="button" onClick={()=>void workspace.repairIndex().then(result=>setStatus(result.partial?'Index recovery incomplete; some results may be missing.':'Local index recovery completed.')).catch(()=>setStatus('Index recovery unavailable.'))}>Repair local index</button>
   <section id="workspace-notes"><h2>Saved records and notes</h2><label>Record kind<select value={view} onChange={e=>{searchGeneration.current++;setView(e.target.value as typeof view);setSearchView(null);selectRecord(null);}}><option value="all">All records</option><option value="chat">Chats</option><option value="note">Notes</option></select></label></section>
   {searchView?<LocalSearchResults view={searchView} onOpen={hit=>void openSearchHit(hit)}/>:
   <ul>{records.filter(r=>view==='all'||r.metadata.kind===view).map(r=><li key={r.metadata.id}><button type="button" onClick={()=>selectRecord(r.metadata.id)}>{r.payload.title||'Untitled'} ({r.metadata.kind})</button></li>)}</ul>}
   {item&&<div key={item.metadata.id+':'+item.metadata.revision}><p>Revision {item.metadata.revision} · {item.metadata.policy.egress} · {item.metadata.origin}</p>
    {item.metadata.kind==='chat'?<LocalChat workspace={workspace} record={item} onChanged={refresh} lockEpoch={vaultLockEpoch}/>:<LocalRecordEditor workspace={workspace} record={item} onChanged={refresh} lockEpoch={vaultLockEpoch}/>}
    {item.metadata.kind==='document'&&<AttachmentPanel workspace={workspace} record={item} onChanged={refresh}/>}
    {item.metadata.kind==='chat'&&<button type="button" disabled={moving} onClick={()=>{const title=window.prompt('Rename chat',item.payload.title);if(title?.trim())void workspace.renameChat(item.metadata.id,item.metadata.revision,title).then(()=>refresh()).catch(()=>setStatus('Unable to rename chat.'));}}>Rename chat</button>}
    <LocalRecordPolicy workspace={workspace} record={item} onChanged={refresh}/>
    <ChatPrivacyAction locked={selectedPrivacy?.locked??true} enabled={workspace.vaultMovesEnabled&&!!selectedPrivacy} pending={moving||selectedPrivacy?.pending===true} remoteCleanupPending={selectedPrivacy?.remoteCleanupPending===true}
     onMove={async()=>{if(moveLease.current||!selectedPrivacy||selectedPrivacy.locked||selectedPrivacy.pending)return;moveLease.current=true;setMoving(true);try{const result=await workspace.moveToVault(item.metadata.id,item.metadata.revision,true);setRecords(old=>old.filter(row=>row.metadata.id!==item.metadata.id));if(selectedRef.current===item.metadata.id)selectRecord(null);await refresh();setStatus('Revision '+result.revision+' fenced locally. Encrypted move and cleanup are pending; unlock Vault to resume.');}catch{setStatus('Move unavailable or Vault locked.');}finally{moveLease.current=false;setMoving(false);}}}/>
    {!selectedPrivacy&&<p role="status">Privacy state unavailable or refreshing; move disabled.</p>}
    <button type="button" disabled={moving} onClick={()=>{if(moveLease.current||!window.confirm('Delete this revision? Cleanup may remain pending.'))return;void workspace.delete(item.metadata.id,item.metadata.revision).then(async result=>{setRecords(old=>old.filter(row=>row.metadata.id!==item.metadata.id));if(selectedRef.current===item.metadata.id)selectRecord(null);await refresh();setStatus(result.cleanup==='cleaned'?'Deleted locally.':'Record inaccessible. Cleanup pending.');}).catch(()=>setStatus('Delete failed or record changed.'));}}>Delete selected record</button>
   </div>}
  </>}
 </section>;
}
