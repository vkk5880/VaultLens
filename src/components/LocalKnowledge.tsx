import {useCallback,useEffect,useRef,useState} from 'react';
import type {NormalRecord} from '../core/storage/schema';
import type {WorkspaceRelease} from '../core/knowledge/local-workspace';
import {LocalWorkspace} from '../core/knowledge/local-workspace';
import {ChatPrivacyAction} from './ChatPrivacyAction';
import {WorkspaceSync} from './WorkspaceSync';
import {WorkspaceStorage} from './WorkspaceStorage';
import {VaultPanel} from './VaultPanel';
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
 const [query,setQuery]=useState(''),[searchView,setSearchView]=useState<LocalSearchView|null>(null);
 const current=useRef<LocalWorkspace|null>(null),generation=useRef(0),searchGeneration=useRef(0);
 const refresh=useCallback(async()=>{
  const w=current.current;if(!w)return;
  const ticket=++generation.current;searchGeneration.current++;setRecords([]);setSearchView(null);
  try{const result=await w.list();if(ticket!==generation.current)return;setRecords(result.records);setStatus(result.partial?'Showing a bounded subset of saved records.':'Local storage ready.');}
  catch{if(ticket===generation.current)setStatus('Storage unavailable or changed. Reload to retry.');}
 },[]);
 useEffect(()=>{
  let disposed=false;let opened:LocalWorkspace|null=null;
  setWorkspace(null);setRecords([]);setSelected(null);setSearchView(null);
  void LocalWorkspace.open(()=>{if(!disposed){setSelected(null);void refresh();}},()=>{if(!disposed)setStatus('Close other VaultLens tabs to finish the database upgrade.');},async(from,to)=>!disposed&&window.confirm('Upgrade local database from version '+from+' to '+to+'? Device Only is on; a recovery export is not authorized in this mode. Cancel to keep the existing database.'),undefined,transitionVerified,recoveryVerified,release)
   .then(w=>{if(disposed){w.close();return;}opened=w;current.current=w;setWorkspace(w);void refresh();
    void w.recoverStartup().then(result=>{if(!disposed&&(result.cleanupPending||result.blobPending||result.indexPartial))setStatus('Local recovery has pending work.');}).catch(()=>{if(!disposed)setStatus('Some local recovery work is pending.');});})
   .catch(()=>{if(!disposed)setStatus('Local storage unavailable. No records were changed.');});
  return()=>{disposed=true;generation.current++;searchGeneration.current++;opened?.close();if(current.current===opened)current.current=null;};
 },[refresh,release,transitionVerified,recoveryVerified]);
 const item=records.find(r=>r.metadata.id===selected);
 async function search(){
  if(!workspace||current.current!==workspace)return;
  const ticket=++searchGeneration.current;setSearchView(null);setSelected(null);
  try{const result=await workspace.search({text:query});if(ticket!==searchGeneration.current||current.current!==workspace)return;
   setSearchView(result);setStatus(result.status==='partial'?'Partial search results.':result.status==='no-match'?'No matching records.':'Local search results.');}
  catch{if(ticket===searchGeneration.current&&current.current===workspace)setStatus('Search unavailable.');}
 }
 async function openSearchHit(hit:LocalSearchHit){
  if(!workspace||current.current!==workspace)return;
  const ticket=++searchGeneration.current;setSelected(null);
  try{
   const record=await workspace.read(hit.id);
   if(ticket!==searchGeneration.current||current.current!==workspace)return;
   if(!record||!matchesSearchRevision(hit,record)){
    setSearchView(null);setStatus('Record changed. Search again.');return;
   }
   setRecords(previous=>[...previous.filter(r=>r.metadata.id!==hit.id),record]);
   setSelected(hit.id);
  }catch{if(ticket===searchGeneration.current&&current.current===workspace){setSearchView(null);setStatus('Record unavailable. Search again.');}}
 }
 return <section aria-label="Local knowledge">
  <p role="status">{status}</p>
  {workspace&&<>
   <OfflineSetup workspace={workspace}/>
   <VaultPanel workspace={workspace}/>
   <WorkspaceStorage workspace={workspace} onChanged={refresh}/>
   <WorkspaceSync workspace={workspace} selected={item??null}/>
   <KnowledgeCapture onCapture={async input=>{const result=await workspace.capture(input);await refresh();if(result.index!=='READY')setStatus('Saved locally. Indexing pending.');}}/>
   <form onSubmit={e=>{e.preventDefault();void search();}}><label>Search local knowledge<input value={query} onChange={e=>{searchGeneration.current++;setSearchView(null);setQuery(e.target.value);}} maxLength={512}/></label><button>Search</button><button type="button" onClick={()=>void refresh()}>Show all</button></form>
   <button type="button" onClick={()=>void workspace.recoverCleanup().then(result=>setStatus(result.pending?'Cleanup still pending.':'Local cleanup recovered.')).catch(()=>setStatus('Cleanup unavailable.'))}>Resume local cleanup</button>
   <button type="button" onClick={()=>void workspace.repairIndex().then(()=>setStatus('Index recovery requested.')).catch(()=>setStatus('Index recovery unavailable.'))}>Repair local index</button>
   <button type="button" onClick={()=>void workspace.newChat('New chat').then(async r=>{await refresh();setSelected(r.id);}).catch(()=>setStatus('Unable to create chat.'))}>New local chat</button>
   {searchView?<LocalSearchResults view={searchView} onOpen={hit=>void openSearchHit(hit)}/>:
   <ul>{records.map(r=><li key={r.metadata.id}><button type="button" onClick={()=>setSelected(r.metadata.id)}>{r.payload.title||'Untitled'} ({r.metadata.kind})</button></li>)}</ul>}
   {item&&<div key={item.metadata.id+':'+item.metadata.revision}>
    {item.metadata.kind==='chat'?<LocalChat workspace={workspace} record={item} onChanged={refresh}/>:<LocalRecordEditor workspace={workspace} record={item} onChanged={refresh}/>}
    {item.metadata.kind==='document'&&<AttachmentPanel workspace={workspace} record={item} onChanged={refresh}/>}
    <LocalRecordPolicy workspace={workspace} record={item} onChanged={refresh}/>
    <ChatPrivacyAction locked={false} enabled={workspace.vaultMovesEnabled} pending={false} remoteCleanupPending={false}
     onMove={async()=>{try{await workspace.moveToVault(item.metadata.id,item.metadata.revision,true);setSelected(null);await refresh();setStatus('Record fenced. Unlock Vault and resume the move.');}catch{setStatus('Move unavailable or Vault locked.');}}}/>
    <button type="button" onClick={()=>{if(!window.confirm('Delete this revision? Cleanup may remain pending.'))return;void workspace.delete(item.metadata.id,item.metadata.revision).then(async result=>{setSelected(null);await refresh();setStatus(result.cleanup==='cleaned'?'Deleted locally.':'Record inaccessible. Cleanup pending.');}).catch(()=>setStatus('Delete failed or record changed.'));}}>Delete selected record</button>
   </div>}
  </>}
 </section>;
}
