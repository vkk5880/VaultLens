import {useEffect,useRef,useState} from 'react';
import {EditorState,Compartment} from '@codemirror/state';
import {EditorView} from '@codemirror/view';
import {markdown} from '@codemirror/lang-markdown';
import {SafeMarkdown} from './SafeMarkdown';

const LIMIT=131072;
interface EditorProps{value:string;onChange:(value:string)=>void;disabled?:boolean;styleNonce?:string|null;sessionKey?:string|number}

/** The enhanced editor is only mounted with host-verified local assets and a CSP style nonce. */
function CodeMirrorDraft({value,onChange,disabled=false,styleNonce,sessionKey=0,onUnavailable}:EditorProps&{styleNonce:string;onUnavailable:()=>void}){
 const host=useRef<HTMLDivElement>(null),view=useRef<EditorView|null>(null);
 const editable=useRef(new Compartment());
 const latest=useRef({value,onChange,disabled,onUnavailable});
 useEffect(()=>{latest.current={value,onChange,disabled,onUnavailable};},[value,onChange,disabled,onUnavailable]);
 useEffect(()=>{
  if(!host.current)return;
  let editor:EditorView|undefined;
  try{
   editor=new EditorView({parent:host.current,state:EditorState.create({doc:latest.current.value,extensions:[
    markdown(),EditorView.lineWrapping,EditorView.cspNonce.of(styleNonce),
    EditorView.contentAttributes.of({'aria-label':'Markdown draft','aria-multiline':'true'}),
    editable.current.of([EditorView.editable.of(!latest.current.disabled),EditorState.readOnly.of(latest.current.disabled)]),
    EditorState.changeFilter.of(transaction=>!transaction.docChanged||transaction.newDoc.length<=LIMIT),
    EditorView.updateListener.of(update=>{
     if(update.docChanged&&!latest.current.disabled){
      const text=update.state.doc.toString();if(text!==latest.current.value)latest.current.onChange(text);
     }
    }),
   ]})});
   view.current=editor;
  }catch{editor?.destroy();latest.current.onUnavailable();}
  return()=>{editor?.destroy();if(view.current===editor)view.current=null;};
 },[styleNonce,sessionKey]);
 useEffect(()=>{
  const editor=view.current;if(!editor||editor.state.doc.toString()===value)return;
  editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:value}});
 },[value]);
 useEffect(()=>{
  view.current?.dispatch({effects:editable.current.reconfigure([EditorView.editable.of(!disabled),EditorState.readOnly.of(disabled)])});
 },[disabled]);
 return <div ref={host}/>;
}

export function MarkdownEditor({value,onChange,disabled=false,styleNonce,sessionKey=0}:EditorProps){
 const [preview,setPreview]=useState(false),[editorFailed,setEditorFailed]=useState(false);
 useEffect(()=>{setPreview(false);},[sessionKey]);
 return <div className="markdown-editor">
  {styleNonce&&!editorFailed?<CodeMirrorDraft value={value} onChange={onChange} disabled={disabled} styleNonce={styleNonce} sessionKey={sessionKey} onUnavailable={()=>setEditorFailed(true)}/>:
   <label>Markdown draft<textarea value={value} maxLength={LIMIT} disabled={disabled} onChange={e=>onChange(e.target.value)}/></label>}
  <button type="button" aria-expanded={preview} onClick={()=>setPreview(v=>!v)}>{preview?'Hide preview':'Preview Markdown'}</button>
  {preview&&<SafeMarkdown text={value} enhanced/>}
 </div>;
}