import {useState} from 'react';
import {SafeMarkdown} from './SafeMarkdown';
export function MarkdownEditor({value,onChange,disabled=false}:{value:string;onChange:(value:string)=>void;disabled?:boolean}){
 const [preview,setPreview]=useState(false);
 return <div className="markdown-editor">
  <label>Markdown draft<textarea value={value} maxLength={131072} disabled={disabled} onChange={e=>onChange(e.target.value)}/></label>
  <button type="button" aria-expanded={preview} onClick={()=>setPreview(v=>!v)}>{preview?'Hide preview':'Preview Markdown'}</button>
  {preview&&<SafeMarkdown text={value}/>}
 </div>;
}
