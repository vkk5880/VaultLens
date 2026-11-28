import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {Turn} from '../core/storage/schema';
import {LocalDraftActions} from './LocalDraftActions';
import {MarkdownEditor} from './MarkdownEditor';

function safeMarkdownFilename(title:string){
 const slug=title.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,48);
 return (slug||'vaultlens-note')+'.md';
}

export function SaveNote({workspace,thread,revision,turn,onSaved,disabled,lockEpoch=0}:{workspace:LocalWorkspace;thread:string;revision:number;turn:Turn;onSaved:()=>Promise<void>;disabled:boolean;lockEpoch?:number}){
 const [open,setOpen]=useState(false),[title,setTitle]=useState(''),[text,setText]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const [sessionKey,setSessionKey]=useState(0);
 const active=useRef<AbortController|null>(null),trigger=useRef<HTMLButtonElement|null>(null);
 useEffect(()=>()=>{active.current?.abort();active.current=null;setOpen(false);setText('');setTitle('');setStatus('');setBusy(false);setSessionKey(k=>k+1);},[workspace,thread,revision,turn.id,lockEpoch]);
 function close(restoreFocus=false){
  active.current?.abort();active.current=null;setOpen(false);setText('');setTitle('');setStatus('');setBusy(false);setSessionKey(k=>k+1);
  if(restoreFocus)window.setTimeout(()=>trigger.current?.focus(),0);
 }
 function exportMarkdown(){
  if(disabled||busy||!text.trim()||!window.confirm('Download this reviewed Markdown draft as a local .md file? Nothing leaves this device.'))return;
  const blob=new Blob([text],{type:'text/markdown;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  try{
   const link=document.createElement('a');
   link.href=url;link.download=safeMarkdownFilename(title);link.rel='noopener';
   document.body.appendChild(link);link.click();link.remove();
   setStatus('Reviewed Markdown exported locally.');
   }finally{
    window.setTimeout(()=>{if(typeof URL.revokeObjectURL==='function')URL.revokeObjectURL(url);},0);
   }
 }
 if(turn.role!=='assistant'||turn.status!=='complete')return null;
 return <div>
  {!open?<button ref={trigger} type="button" disabled={disabled} onClick={()=>{setTitle('Note from chat');setText(turn.text);setSessionKey(k=>k+1);setOpen(true);}}>Edit and save as note</button>:
   <form aria-label="Save completed response" onSubmit={event=>{
    event.preventDefault();if(disabled||busy||active.current)return;
    if(!window.confirm('Save this reviewed Markdown draft as a local-only Normal note linked to the current chat revision?'))return;
    const lease=new AbortController();active.current=lease;setBusy(true);setStatus('');
    void workspace.saveCompletedNote(thread,revision,turn.id,title,text,true,lease.signal).then(async()=>{
     if(!lease.signal.aborted){close(true);await onSaved();}
    }).catch(()=>{if(!lease.signal.aborted)setStatus('Note could not be saved. Draft retained; check the source revision.');})
     .finally(()=>{if(active.current===lease){active.current=null;setBusy(false);}});
   }}>
    <p>Destination: Normal local storage (not encrypted Vault). The original chat revision remains linked.</p>
    <label>Note title<input value={title} onChange={e=>setTitle(e.target.value)} maxLength={256} required disabled={busy||disabled}/></label>
    <MarkdownEditor value={text} onChange={setText} disabled={busy||disabled} styleNonce={workspace.markdownEditorNonce} sessionKey={sessionKey}/>
    <LocalDraftActions workspace={workspace} id={thread} revision={revision} text={text} disabled={busy||disabled} onApply={setText}/>
    <button type="submit" disabled={busy||disabled||!text.trim()||!title.trim()}>Save reviewed note</button>
    <button type="button" disabled={busy||disabled||!text.trim()} onClick={exportMarkdown}>Export Markdown (.md)</button>
    <button type="button" onClick={()=>close(true)}>Cancel note draft</button>
    <p role="status">{status}</p>
   </form>}
 </div>;
}