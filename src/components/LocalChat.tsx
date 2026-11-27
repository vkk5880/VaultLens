import {useEffect,useState,useRef} from 'react';
import type {NormalRecord} from '../core/storage/schema';
import {threadSchema} from '../core/storage/schema';
import {CloudComposer} from './CloudComposer';
import {SafeMarkdown} from './SafeMarkdown';
import {SourceViewer} from './SourceViewer';
import {SaveNote} from './SaveNote';
import {MutationReview} from './MutationReview';
import type {MutationPreview} from '../core/tools/mutation-review';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';

export function LocalChat({record,workspace,onChanged}:{record:NormalRecord;workspace:LocalWorkspace;onChanged:()=>Promise<void>}){
 const {turns}=threadSchema.parse(record.payload.fields);
 const [draft,setDraft]=useState(''),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const [cloudActive,setCloudActive]=useState(false),[partial,setPartial]=useState(''),[setup,setSetup]=useState(false);
 const [deviceState,setDeviceState]=useState(workspace.aiState),[tools,setTools]=useState(false),[proposal,setProposal]=useState<MutationPreview|null>(null);
 const active=useRef<AbortController|null>(null);
 useEffect(()=>()=>{active.current?.abort();workspace.cancelAI();},[workspace]);
 const id=record.metadata.id,revision=record.metadata.revision;
 useEffect(()=>{let active=true;void workspace.loadDraft(id,revision).then(t=>{if(active){setDraft(t??'');setReady(true);}}).catch(()=>{if(active)setStatus('Draft unavailable.');});return()=>{active=false;};},[workspace,id,revision]);
 const last=turns[turns.length-1];
 return <section aria-label="Local chat history">
  <h3>{record.payload.title}</h3><p>{workspace.aiAvailable?'Local AI: '+deviceState:'AI is not configured. You can save messages and drafts locally.'}</p>
  {turns.map(turn=><article key={turn.id} className="chat-turn" aria-label={turn.role==='assistant'?'Assistant response':'User message'}>
   <strong>{turn.role==='assistant'?'Assistant':'You'}</strong>
   {turn.role==='assistant'?<SafeMarkdown text={turn.text}/>:<p style={{whiteSpace:'pre-wrap'}}>{turn.text}</p>}
   {turn.evidence.map((ref,i)=><SourceViewer key={i} workspace={workspace} thread={id} revision={revision} turn={turn.id} reference={ref} label={'Source '+(i+1)}/>)}
   <SaveNote workspace={workspace} thread={id} revision={revision} turn={turn} onSaved={onChanged} disabled={busy||cloudActive||setup||!!proposal}/>
   {turn.role==='user'&&<button type="button" disabled={busy||cloudActive||setup||!!proposal} onClick={()=>setDraft(turn.text)}>Reuse as new draft</button>}
  </article>)}
  <label>Draft<textarea value={draft} onChange={e=>setDraft(e.target.value)} maxLength={32768} disabled={!ready||busy||cloudActive}/></label>
  <button type="button" disabled={!ready||busy||cloudActive} onClick={()=>{setBusy(true);void workspace.draft(id,revision,draft).then(()=>setStatus('Draft saved.')).catch(()=>setStatus('Draft not saved.')).finally(()=>setBusy(false));}}>Save draft</button>
  <button type="button" disabled={!ready||busy||cloudActive||setup||!draft.trim()} onClick={()=>{setBusy(true);void workspace.addUserTurn(id,revision,draft,last?.id??null,last?.branchId??crypto.randomUUID()).then(()=>onChanged()).catch(()=>setStatus('Message not saved.')).finally(()=>setBusy(false));}}>Save message</button>
  {workspace.modelDownloadAvailable&&deviceState!=='ready'&&<section aria-label="Model download">
   {!setup?<button type="button" disabled={busy||cloudActive} onClick={()=>{
    const controller=new AbortController();active.current=controller;setBusy(true);
    void workspace.openModelSetup(controller.signal).then(()=>{setSetup(true);setStatus('Model download permission opened. No prompt was sent.');}).catch(()=>setStatus('Model setup unavailable.')).finally(()=>setBusy(false));
   }}>Authorize model download setup</button>:<>
    <button type="button" disabled={busy} onClick={()=>{
     const controller=active.current;if(!controller)return;setBusy(true);
     void workspace.downloadDevice(controller.signal,n=>setStatus('Preparing model: '+Math.round(n*100)+'%')).then(()=>setStatus('Preparation finished. Offline verification is still required.')).catch(()=>setStatus('Preparation unavailable.')).finally(()=>{setSetup(false);setDeviceState(workspace.aiState);setBusy(false);});
    }}>Start authorized download</button>
    <button type="button" onClick={()=>{active.current?.abort();workspace.cancelCloudAI();setSetup(false);}}>Cancel download setup</button>
   </>}
  </section>}
  {workspace.aiAvailable&&<>
   <button type="button" disabled={busy||cloudActive||setup||deviceState==='ready'} onClick={()=>{
    const controller=new AbortController();active.current=controller;setBusy(true);
    void workspace.prepareAI(controller.signal,n=>setStatus('Preparing local model: '+Math.round(n*100)+'%'))
     .then(()=>setStatus('Local model ready.')).catch(()=>setStatus('Model preparation unavailable.')).finally(()=>{setDeviceState(workspace.aiState);setBusy(false);});
   }}>Prepare on-device model</button>
   <label><input type="checkbox" checked={tools} disabled={busy||cloudActive} onChange={e=>setTools(e.target.checked)}/>Use local knowledge tools</label>
   <button type="button" disabled={busy||cloudActive||setup||!ready||!draft.trim()||deviceState!=='ready'||!!proposal} onClick={()=>{
    const controller=new AbortController();active.current=controller;setBusy(true);setPartial('');
    void workspace.answerChat(id,revision,draft,controller.signal,tools,value=>{if(!controller.signal.aborted)setPartial(old=>(old+value).slice(0,49152));}).then(async answer=>{
     if(controller.signal.aborted)return;
     if(answer.proposal){setProposal(answer.proposal);setStatus('Review proposed change. Nothing has been written.');}
     else{setStatus('Local response saved.');await onChanged();}
    }).catch(()=>setStatus('Local inference unavailable or context changed. Your draft was not sent.')).finally(()=>{setPartial('');setBusy(false);});
   }}>Ask on device</button>
   {busy&&<button type="button" onClick={()=>{active.current?.abort();workspace.cancelAI();setPartial('');setStatus('Stopped.');}}>Stop</button>}
   {proposal&&<MutationReview preview={proposal} onConfirm={async(id,digest)=>{await workspace.confirmAI(id,digest);setProposal(null);await onChanged();}}
    onCancel={()=>{workspace.cancelAI();setProposal(null);}}/>}
  </>}
  {partial&&<section aria-label="Uncommitted partial response"><p>Generating locally — not yet saved</p><SafeMarkdown text={partial}/></section>}
  <CloudComposer workspace={workspace} thread={id} revision={revision} question={draft} disabled={busy||setup||!!proposal||!ready} onActive={setCloudActive} onChanged={onChanged}/>
  <button type="button" disabled={busy||cloudActive||setup||!turns.length} onClick={()=>{
   if(!window.confirm('Replace the current draft with a deferred review intent referencing the latest saved turns? Nothing will be sent.'))return;
   void workspace.deferCloudReview(id,revision,'sanitize-cloud',turns.slice(-8).map(t=>t.id)).then(()=>{setDraft('');setStatus('Review intent saved locally. Reconnect does not send it.');}).catch(()=>setStatus('Unable to save review intent.'));
  }}>Defer public review</button>
  <button type="button" disabled={busy||cloudActive} onClick={()=>void workspace.loadCloudReview(id,revision).then(intent=>{
   setStatus(intent?'Deferred review exists. Write a new independent public question or select Sanitize & cloud. No request was sent.':'No deferred review.');
  }).catch(()=>setStatus('Deferred review unavailable.'))}>Inspect deferred review</button>
  <p role="status">{status}</p>
 </section>;
}
