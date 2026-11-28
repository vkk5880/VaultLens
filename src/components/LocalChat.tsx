import {useCallback,useEffect,useState,useRef} from 'react';
import type {NormalRecord} from '../core/storage/schema';
import {threadSchema,threadBranchTips} from '../core/storage/schema';
import {CHAT_PROMPT_LIMIT,CHAT_DRAFT_LIMIT,appendChatPreview} from '../core/contracts/runtime';
import {InferenceStatus} from './InferenceStatus';
import {VoiceControls} from './VoiceControls';
import {ExecutionInspector} from './ExecutionInspector';
import {CloudDrafts} from './CloudDrafts';
import {CloudComposer} from './CloudComposer';
import type {ComposerMode} from '../core/ai/route-policy';
import {ChatControls,preferLocal} from './ChatControls';
import {SafeMarkdown} from './SafeMarkdown';
import {SourceViewer} from './SourceViewer';
import {SaveNote} from './SaveNote';
import {MutationReview} from './MutationReview';
import type {MutationPreview} from '../core/tools/mutation-review';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';

export function LocalChat({record,workspace,onChanged,lockEpoch=0}:{record:NormalRecord;workspace:LocalWorkspace;onChanged:()=>Promise<void>;lockEpoch?:number}){
 const {turns}=threadSchema.parse(record.payload.fields);
 const [draft,setDraft]=useState(''),[ready,setReady]=useState(false),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const [cloudActive,setCloudActive]=useState(false),[partial,setPartial]=useState(''),[setup,setSetup]=useState(false);
 const [deviceState,setDeviceState]=useState(workspace.aiState),[tools,setTools]=useState(false),[proposal,setProposal]=useState<MutationPreview|null>(null);
 const active=useRef<AbortController|null>(null),localWrite=useRef(false),cloudLease=useRef(false);
 const onCloudActive=useCallback((value:boolean)=>{cloudLease.current=value;setCloudActive(value);},[]);
 const canStartLocalAction=()=>!active.current&&!localWrite.current&&!cloudLease.current;
 const canStartCloud=()=>canStartLocalAction()&&workspace.chatAIIdle;
 const [mode,setMode]=useState<ComposerMode>('auto');
 const [fork,setFork]=useState<{parentId:string|null;regenerateUserId?:string}|null>(null);
 const [branchTip,setBranchTip]=useState<string|null>(null);
 const [strict,setStrict]=useState(workspace.strictState),[hostIdle,setHostIdle]=useState(workspace.chatAIIdle);
 useEffect(()=>{const timer=window.setInterval(()=>{setStrict(workspace.strictState);setDeviceState(workspace.aiState);setHostIdle(workspace.chatAIIdle);},250);return()=>window.clearInterval(timer);},[workspace]);
 useEffect(()=>()=>{const lease=active.current;active.current=null;if(lease){lease.abort();workspace.cancelAI();}},[workspace]);
 useEffect(()=>()=>{if(proposal)workspace.cancelAI();},[workspace,proposal]);
 const id=record.metadata.id,revision=record.metadata.revision;
 useEffect(()=>{let active=true;void workspace.loadDraft(id,revision).then(t=>{if(active){setDraft(t??'');setReady(true);}}).catch(()=>{if(active)setStatus('Draft unavailable.');});return()=>{active=false;};},[workspace,id,revision]);
 const last=turns[turns.length-1];
 const tips=threadBranchTips(turns);
 const visible=[] as typeof turns;
 let cursor:(typeof turns)[number]|undefined=turns.find(turn=>turn.id===branchTip)??last;
 while(cursor){visible.unshift(cursor);cursor=turns.find(turn=>turn.id===cursor?.parentId);}
 const blocked=busy||cloudActive||setup||!!proposal;
 const effectiveMode:ComposerMode=workspace.cloudAIAvailable&&strict!=='STRICT_PENDING'?mode:'auto';
 const localRoute=preferLocal(effectiveMode,deviceState==='ready',workspace.cloudAIAvailable);
 const selectedParent=visible.at(-1)?.id??null;
 const localReady=localRoute&&ready&&deviceState==='ready'&&strict!=='ONLINE_ALLOWED'&&hostIdle;
 const readiness=workspace.deviceReadiness??deviceState;
 const updateDraft=(value:string)=>{setDraft(value);if(fork?.regenerateUserId!==undefined)setFork({parentId:fork.parentId});};
 const saveLocal=async(work:()=>Promise<void>)=>{
  if(!canStartLocalAction()||blocked||!ready)return;
  localWrite.current=true;setBusy(true);
  try{await work();}finally{localWrite.current=false;setBusy(false);}
 };
 const ask=async(question:string,parentId?:string|null,regenerateUserId?:string)=>{
  if(!canStartCloud()||blocked||!localReady||!question.trim()||question.length>CHAT_PROMPT_LIMIT)return;
  const controller=new AbortController();active.current=controller;setBusy(true);setPartial('');
  const current=()=>active.current===controller&&!controller.signal.aborted;
  try{
   const answer=await workspace.answerChat(id,revision,question,controller.signal,tools,value=>{if(current())setPartial(old=>appendChatPreview(old,value));},parentId,regenerateUserId);
   if(!current())return;
   if(answer.proposal){setProposal(answer.proposal);setStatus('Review proposed change. Nothing has been written.');}
   else{setDraft('');setFork(null);setBranchTip(null);setStatus('Local response saved.');await onChanged();}
  }catch{if(current())setStatus('Local inference unavailable or context changed. No cloud fallback.');}
  finally{if(active.current===controller){active.current=null;setPartial('');setBusy(false);}}
 };
 return <section aria-label="Local chat history">
  <InferenceStatus workspace={workspace}/>
  <ExecutionInspector workspace={workspace} id={id} revision={revision}/>
  <h3>{record.payload.title}</h3><p>{workspace.aiAvailable?'Local AI: '+readiness:'Local AI ('+readiness+') is not configured in this browser. You can save messages and drafts locally.'}</p>
  <p role="status">Device Only: {strict==='STRICT_READY'?'on — verified by host':strict==='ONLINE_ALLOWED'?'off — authorized online session':'on — pending host verification; cloud blocked'}</p>
  <ChatControls mode={effectiveMode} disabled={blocked} strictState={strict} cloudAvailable={workspace.cloudAIAvailable} onChange={setMode}/>
  {tips.length>1&&<label>Conversation branch<select value={branchTip??last?.id??''} disabled={blocked} onChange={e=>{setBranchTip(e.target.value===last?.id?null:e.target.value);setFork(null);}}>{tips.map((turn,i)=><option key={turn.id} value={turn.id}>Branch {i+1}</option>)}</select></label>}
  {visible.map(turn=><article key={turn.id} className="chat-turn" aria-label={turn.role==='assistant'?'Assistant response':'User message'}>
   <strong>{turn.role==='assistant'?'Assistant':'You'}</strong>
   {turn.role==='assistant'?<SafeMarkdown text={turn.text} enhanced={turn.status==='complete'}/>:<p style={{whiteSpace:'pre-wrap'}}>{turn.text}</p>}
   {turn.evidence.map((ref,i)=><SourceViewer key={i} workspace={workspace} thread={id} revision={revision} turn={turn.id} reference={ref} label={'Source '+(i+1)} lockEpoch={lockEpoch}/>)}
   <SaveNote workspace={workspace} thread={id} revision={revision} turn={turn} onSaved={onChanged} disabled={busy||cloudActive||setup||!!proposal} lockEpoch={lockEpoch}/>
   {turn.role==='user'&&<button type="button" disabled={blocked||!ready} onClick={()=>{setDraft(turn.text);setFork({parentId:turn.parentId});}}>Edit and resend</button>}
   {turn.role==='assistant'&&<button type="button" disabled={blocked||!ready||!hostIdle||(!localReady&&(localRoute||!workspace.cloudAIAvailable))||!turns.some(t=>t.id===turn.parentId&&t.role==='user'&&t.text.length<=CHAT_PROMPT_LIMIT)} onClick={()=>{const question=turns.find(t=>t.id===turn.parentId&&t.role==='user');if(!question||!canStartCloud())return;if(localReady)void ask(question.text,question.parentId,question.id);else{setDraft(question.text);setFork({parentId:question.parentId,regenerateUserId:question.id});}}}>Regenerate</button>}
  </article>)}
  <VoiceControls workspace={workspace} id={id} revision={revision} lastResponse={visible.filter(t=>t.role==='assistant'&&t.status==='complete').at(-1)?.id} disabled={!ready||busy||cloudActive||setup||!!proposal} onTranscript={text=>{setDraft(old=>[old,text].filter(Boolean).join(' ').slice(0,CHAT_DRAFT_LIMIT));setFork(old=>old?.regenerateUserId!==undefined?{parentId:old.parentId}:old);}}/>
  <label>Draft<textarea value={draft} onChange={e=>updateDraft(e.target.value)} maxLength={CHAT_DRAFT_LIMIT} disabled={!ready||blocked}/></label>
  <button type="button" disabled={!ready||blocked} onClick={()=>void saveLocal(async()=>{try{await workspace.draft(id,revision,draft);setStatus('Draft saved.');}catch{setStatus('Draft not saved.');}})}>Save draft</button>
  <button type="button" disabled={!ready||blocked||!draft.trim()||fork?.regenerateUserId!==undefined} onClick={()=>{const parentId=fork?fork.parentId:selectedParent;const parent=turns.find(t=>t.id===parentId);const branchId=!fork&&parent&&!turns.some(t=>t.branchId===parent.branchId&&t.parentId===parent.id)?parent.branchId:crypto.randomUUID();void saveLocal(async()=>{try{await workspace.addUserTurn(id,revision,draft,parentId,branchId);setDraft('');setFork(null);setBranchTip(null);await onChanged();}catch{setStatus('Message not saved.');}});}}>Save message</button>
  {fork&&<p>{fork.regenerateUserId?'Regeneration creates a new assistant branch after the existing user message.':'Editing a previous message creates a separate local branch.'} <button type="button" disabled={blocked} onClick={()=>setFork(null)}>Cancel edit</button></p>}
  {draft.length>CHAT_PROMPT_LIMIT&&<p>Inference prompts are limited to {CHAT_PROMPT_LIMIT.toLocaleString()} characters. Longer text can still be saved as a draft.</p>}
  {workspace.modelDownloadAvailable&&deviceState!=='ready'&&<section aria-label="Model download">
   {!setup?<button type="button" disabled={blocked||!hostIdle} onClick={()=>{
    if(!canStartCloud()||blocked)return;
    const controller=new AbortController();active.current=controller;setBusy(true);
    void workspace.openModelSetup(controller.signal).then(()=>{if(active.current===controller&&!controller.signal.aborted){setSetup(true);setStatus('Model download permission opened. No prompt was sent.');}}).catch(()=>{if(active.current===controller){active.current=null;setStatus('Model setup unavailable.');}}).finally(()=>setBusy(false));
   }}>Authorize model download setup</button>:<>
    <button type="button" disabled={busy} onClick={()=>{
     const controller=active.current;if(!controller)return;setBusy(true);
     void workspace.downloadDevice(controller.signal,n=>{if(active.current===controller&&!controller.signal.aborted)setStatus('Preparing model: '+Math.round(n*100)+'%');}).then(()=>{if(active.current===controller&&!controller.signal.aborted)setStatus('Preparation finished. Offline verification is still required.');}).catch(()=>{if(active.current===controller&&!controller.signal.aborted)setStatus('Preparation unavailable.');}).finally(()=>{if(active.current===controller){setSetup(false);setDeviceState(workspace.aiState);active.current=null;setBusy(false);}});
    }}>Start authorized download</button>
    <button type="button" disabled={busy} onClick={()=>{const lease=active.current;if(!lease)return;lease.abort();setBusy(true);void workspace.cancelCloudAI().then(()=>{if(active.current===lease)setStatus(workspace.strictState==='STRICT_READY'?'Setup cancelled. Device Only ready.':'Setup cancelled; teardown pending.');}).catch(()=>{if(active.current===lease)setStatus('Device Only teardown pending.');}).finally(()=>{if(active.current===lease){active.current=null;setSetup(false);setBusy(false);}});}}>Cancel download setup</button>
   </>}
  </section>}
  {workspace.aiAvailable&&<>
   <button type="button" disabled={blocked||!hostIdle||deviceState==='ready'} onClick={()=>{
    if(!canStartCloud()||blocked)return;
    const controller=new AbortController();active.current=controller;setBusy(true);
    void workspace.prepareAI(controller.signal,n=>{if(active.current===controller&&!controller.signal.aborted)setStatus('Preparing local model: '+Math.round(n*100)+'%');})
     .then(()=>{if(active.current===controller&&!controller.signal.aborted)setStatus('Local model ready.');}).catch(()=>{if(active.current===controller&&!controller.signal.aborted)setStatus('Model preparation unavailable.');}).finally(()=>{if(active.current===controller){setDeviceState(workspace.aiState);active.current=null;setBusy(false);}});
   }}>Prepare on-device model</button>
   <label><input type="checkbox" checked={tools} disabled={blocked} onChange={e=>setTools(e.target.checked)}/>Use local knowledge tools</label>
   <button type="button" disabled={blocked||!localReady||!draft.trim()||draft.length>CHAT_PROMPT_LIMIT} onClick={()=>void ask(draft,fork?fork.parentId:selectedParent===last?.id?undefined:selectedParent,fork?.regenerateUserId)}>Ask on device</button>
   {busy&&active.current&&<button type="button" onClick={()=>{active.current?.abort();workspace.cancelAI();setPartial('');setStatus('Stop requested. Any already committed response remains saved.');}}>Stop</button>}
   {proposal&&<MutationReview preview={proposal} onConfirm={async(id,digest)=>{await workspace.confirmAI(id,digest);setProposal(null);await onChanged();}}
    onCancel={()=>{workspace.cancelAI();setProposal(null);}}/>}
  </>}
  {partial&&<section aria-label="Uncommitted partial response"><p>Generating locally — not yet saved</p><SafeMarkdown text={partial} streaming/></section>}
  <CloudComposer workspace={workspace} thread={id} revision={revision} question={draft} mode={effectiveMode} parentId={fork?fork.parentId:selectedParent===last?.id||!last?undefined:selectedParent} regenerateUserId={fork?.regenerateUserId} canStart={canStartCloud} disabled={busy||setup||!!proposal||!ready} onActive={onCloudActive} onChanged={onChanged}/>
  <CloudDrafts workspace={workspace} thread={id} revision={revision} turns={turns.map(turn=>turn.id)} disabled={busy||cloudActive||setup||!!proposal}/>
  <p role="status">{status}</p>
 </section>;
}
