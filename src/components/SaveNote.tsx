import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {Turn} from '../core/storage/schema';
import {LocalDraftActions} from './LocalDraftActions';
import {MarkdownEditor} from './MarkdownEditor';
export function SaveNote({workspace,thread,revision,turn,onSaved,disabled}:{workspace:LocalWorkspace;thread:string;revision:number;turn:Turn;onSaved:()=>Promise<void>;disabled:boolean}){
 const [open,setOpen]=useState(false),[title,setTitle]=useState(''),[text,setText]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>active.current?.abort(),[workspace,thread,revision,turn.id]);
 function close(){active.current?.abort();active.current=null;setOpen(false);setText('');setTitle('');setStatus('');setBusy(false);}
 if(turn.role!=='assistant'||turn.status!=='complete')return null;
 return <div>
  {!open?<button type="button" disabled={disabled} onClick={()=>{setTitle('Note from chat');setText(turn.text);setOpen(true);}}>Edit and save as note</button>:
   <form aria-label="Save completed response" onSubmit={event=>{
    event.preventDefault();if(disabled||busy||active.current)return;
    if(!window.confirm('Save this reviewed Markdown draft as a local-only Normal note linked to the current chat revision?'))return;
    const lease=new AbortController();active.current=lease;setBusy(true);setStatus('');
    void workspace.saveCompletedNote(thread,revision,turn.id,title,text,true,lease.signal).then(async()=>{
     if(!lease.signal.aborted){close();await onSaved();}
    }).catch(()=>{if(!lease.signal.aborted)setStatus('Note could not be saved. Draft retained; check the source revision.');})
     .finally(()=>{if(active.current===lease){active.current=null;setBusy(false);}});
   }}>
    <p>Destination: Normal local storage (not encrypted Vault). The original chat revision remains linked.</p>
    <label>Note title<input value={title} onChange={e=>setTitle(e.target.value)} maxLength={256} required disabled={busy||disabled}/></label>
    <MarkdownEditor value={text} onChange={setText} disabled={busy||disabled} styleNonce={workspace.markdownEditorNonce}/>
    <LocalDraftActions workspace={workspace} id={thread} revision={revision} text={text} disabled={busy||disabled} onApply={setText}/>
    <button type="submit" disabled={busy||disabled||!text.trim()||!title.trim()}>Save reviewed note</button>
    <button type="button" onClick={close}>Cancel note draft</button>
    <p role="status">{status}</p>
   </form>}
 </div>;
}
