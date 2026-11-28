import {useEffect,useId,useRef,useState} from 'react';
import type {VaultWorkspace} from '../core/knowledge/vault-workspace';
import type {VaultRecord} from '../core/crypto/vault-repository';

type Item=Awaited<ReturnType<VaultWorkspace['list']>>[number];
export function VaultRecords({vault,moveEnabled,onReverse,onResume,syncEnabled,onSync}:{vault:VaultWorkspace;moveEnabled:boolean;onReverse:(id:string,rev:number)=>Promise<void>;onResume:()=>Promise<void>;syncEnabled:boolean;onSync:(id:string,rev:number)=>Promise<void>}){
 const [items,setItems]=useState<Item[]>([]),[selected,setSelected]=useState<VaultRecord|null>(null);
 const [kind,setKind]=useState<'note'|'chat'|'secret'>('note'),[title,setTitle]=useState(''),[text,setText]=useState('');
 const [oldPassword,setOld]=useState(''),[nextPassword,setNext]=useState('');
 const [preview,setPreview]=useState('');
 const [error,setError]=useState(false),[busy,setBusy]=useState(false);
 const contentId=useId();
 const generation=useRef(0),active=useRef(false);
 const current=(ticket:number)=>active.current&&generation.current===ticket&&vault.snapshot().unlocked;
 useEffect(()=>{
  active.current=true;const ticket=++generation.current;
  void vault.list().then(rows=>{if(current(ticket))setItems(rows);}).catch(()=>{if(current(ticket))setError(true);});
  return()=>{active.current=false;generation.current++;};
 },[vault]);
 const clear=()=>{setSelected(null);setTitle('');setText('');setOld('');setNext('');setPreview('');};
 const execute=async(work:()=>Promise<void>,refresh=false)=>{
  const ticket=++generation.current;setBusy(true);setError(false);
  try{
   await work();
   if(refresh&&current(ticket)){const rows=await vault.list();if(current(ticket))setItems(rows);}
  }catch{if(current(ticket))setError(true);}
  finally{if(current(ticket))setBusy(false);}
 };
 const select=(item:Item)=>{
  if(item.kind==='secret'&&!window.confirm('Reveal this secret on screen?'))return;
  clear();
  void execute(async()=>{
   const ticket=generation.current,value=await vault.reveal(item.id,item.kind==='secret');
   if(current(ticket)){setSelected(value);setTitle(value.payload.title);setText(value.metadata.kind==='chat'?'':value.payload.fields.text);}
  });
 };
 return <div>
  <p>Vault records stay encrypted on this device. Browser extensions or compromised application code can access unlocked content. Memory clearing is best effort.</p>
  <ul>{items.map(item=><li key={item.id}><button type="button" disabled={busy} onClick={()=>select(item)}>{item.title||'Untitled'} ({item.kind})</button></li>)}</ul>
  <button type="button" disabled={busy||!moveEnabled} onClick={()=>void execute(onResume,true)}>Resume pending Vault moves</button>
  <button type="button" disabled={busy} onClick={clear}>New protected record</button>
  <label>Store encrypted attachment<input type="file" disabled={busy} onChange={event=>{const file=event.currentTarget.files?.[0];event.currentTarget.value='';if(file)void execute(async()=>{await vault.captureDocument(file);},true);}}/></label>
  <form onSubmit={event=>{
   event.preventDefault();
   const value=selected,name=title,body=text,type=kind;clear();
   void execute(async()=>{
    if(value){if(value.metadata.kind==='chat')await vault.appendChat(value,body);else await vault.replace(value,name,body);}
    else await vault.capture(type,name,body);
   },true);
  }}>
   {!selected&&<label>Kind<select value={kind} onChange={e=>{const value=e.target.value;if(value==='note'||value==='chat'||value==='secret')setKind(value);}}><option value="note">Note</option><option value="chat">Chat</option><option value="secret">Secret</option></select></label>}
   <label>Title<input value={title} maxLength={256} disabled={busy||selected?.metadata.kind==='chat'} onChange={e=>setTitle(e.target.value)}/></label>
   {selected?.metadata.kind==='chat'&&<><pre>{selected.payload.fields.text}</pre>
    <button type="button" disabled={busy} onClick={()=>{const value=selected;clear();void execute(async()=>{await vault.deferCloudReview(value,[]);});}}>Store encrypted public-review reminder</button>
    <button type="button" disabled={busy} onClick={()=>void execute(async()=>{const intent=await vault.loadCloudReview(selected.metadata.id,selected.metadata.revision);setPreview(intent?'Encrypted review intent saved. No outbound request exists.':'No review intent.');})}>Inspect encrypted review reminder</button></>}
   <label htmlFor={contentId}>{selected?.metadata.kind==='chat'?'New message':'Content'}</label><textarea id={contentId} value={text} maxLength={selected?.metadata.kind==='chat'||kind==='chat'?32768:131072} disabled={busy} onChange={e=>setText(e.target.value)}/>
   <button disabled={busy||!!selected&&!['note','chat','secret'].includes(selected.metadata.kind)} type="submit">{selected?'Save revision':'Save encrypted record'}</button>
   {selected?.metadata.kind==='document'&&selected.payload.mime?.startsWith('text/')&&Array.isArray(selected.payload.fields.attachmentIds)&&
    selected.payload.fields.attachmentIds.filter((id):id is string=>typeof id==='string').map(id=><button key={id} type="button" disabled={busy} onClick={()=>{
     if(!window.confirm('Reveal the encrypted attachment in this tab?'))return;
     const recordId=selected.metadata.id;
     void execute(async()=>{const ticket=generation.current,result=await vault.previewAttachment(recordId,id,true);if(current(ticket))setPreview(result);});
    }}>Preview text attachment</button>)}
   {preview&&<pre>{preview}</pre>}
   {selected&&['note','chat'].includes(selected.metadata.kind)&&<button type="button" disabled={busy||!syncEnabled} onClick={()=>{
    if(!window.confirm('Approve this exact revision for encrypted Vault sync? No secret or attachment is uploaded.'))return;
    const {id,revision}=selected.metadata;clear();void execute(()=>onSync(id,revision));
   }}>Stage encrypted sync</button>}
   {selected&&selected.metadata.policy.sync==='NEVER'&&<button type="button" disabled={busy} onClick={()=>{
    const enabled=selected.metadata.policy.egress==='NEVER';
    if(!window.confirm(enabled?(selected.metadata.kind==='secret'?'Permit this exact secret revision in a separately approved encrypted backup?':'Permit this exact revision in an encrypted backup?'):'Revoke future encrypted backup permission?'))return;
    const {id,revision}=selected.metadata;clear();void execute(async()=>{await vault.setBackupPermission(id,revision,enabled,true);});
   }}>{selected.metadata.policy.egress==='NEVER'?'Permit encrypted backup':'Revoke encrypted backup'}</button>}
   {selected&&selected.metadata.kind!=='secret'&&<button type="button" disabled={busy||!moveEnabled} onClick={()=>{
    if(!window.confirm('Move to unencrypted local storage? Cloud and sync stay off.'))return;
    const {id,revision}=selected.metadata;clear();void execute(()=>onReverse(id,revision),true);
   }}>Move to Normal storage</button>}
   {selected&&<button disabled={busy} type="button" onClick={()=>{
    if(!window.confirm('Permanently delete this local Vault record and its local history? Existing backups are unaffected.'))return;
    const {id,revision}=selected.metadata;clear();void execute(()=>vault.remove(id,revision,true),true);
   }}>Delete protected record</button>}
  </form>
  <form onSubmit={event=>{event.preventDefault();const old=oldPassword,next=nextPassword;clear();void execute(()=>vault.changePassword(old,next));}}>
   <h3>Change password</h3><label>Current password<input required type="password" autoComplete="current-password" value={oldPassword} onChange={e=>setOld(e.target.value)}/></label>
   <label>New password<input required type="password" autoComplete="new-password" value={nextPassword} onChange={e=>setNext(e.target.value)}/></label>
   <button disabled={busy} type="submit">Change and lock</button>
  </form>
  {error&&<p role="alert">Protected operation could not be completed. Unlock again if the session changed.</p>}
 </div>;
}
