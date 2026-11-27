import {useEffect,useRef,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {CloudPreview} from '../core/ai/cloud-workspace';
import type {ComposerMode} from '../core/ai/route-policy';
import {ChatControls,preferLocal} from './ChatControls';
import {SafeMarkdown} from './SafeMarkdown';
import {AggregateSelection} from './AggregateSelection';
import {AggregateReview} from './AggregateReview';
import type {AggregateSelection as Selection} from '../core/ai/cloud-aggregate-session';
import {CloudReview} from './CloudReview';
import {RedactionReview} from './RedactionReview';

export function CloudComposer({workspace,thread,revision,question,disabled,onActive,onChanged,mode:controlledMode,parentId}:{
 workspace:LocalWorkspace;thread:string;revision:number;question:string;disabled:boolean;mode?:ComposerMode;parentId?:string|null|undefined;
 onActive:(value:boolean)=>void;onChanged:()=>Promise<void>;
}){
 const [internalMode,setMode]=useState<ComposerMode>('auto'),[preview,setPreview]=useState<CloudPreview|null>(null);
 const mode=controlledMode??internalMode;
 const [approved,setApproved]=useState(false),[busy,setBusy]=useState(false),[status,setStatus]=useState('');
 const [aggregateMode,setAggregateMode]=useState(false),[aggregate,setAggregate]=useState<Selection|null>(null);
 const [media,setMedia]=useState<File[]>([]),[mediaConfirmed,setMediaConfirmed]=useState(false);
 const [publicText,setPublicText]=useState(''),[partial,setPartial]=useState(''),[completedAggregate,setCompletedAggregate]=useState('');
 const controller=useRef<AbortController|null>(null);
 const generation=useRef(0);
 useEffect(()=>()=>{generation.current++;controller.current?.abort();void workspace.cancelCloudAI();},[workspace,thread,revision]);
 useEffect(()=>{setAggregateMode(false);setAggregate(null);setMedia([]);setMediaConfirmed(false);setCompletedAggregate('');},[mode,parentId]);
 function cancel(){
  const ticket=++generation.current;controller.current?.abort();controller.current=null;
  setBusy(true);
  void workspace.cancelCloudAI().finally(()=>{if(ticket===generation.current){setBusy(false);onActive(false);}});
  setPreview(null);setCompletedAggregate('');setAggregateMode(false);setAggregate(null);setMedia([]);setMediaConfirmed(false);setPartial('');setApproved(false);setPublicText('');
 }
 async function prepare(){
  if(disabled||busy||!question.trim()||question.length>4000||controller.current||preferLocal(mode,workspace.aiState==='ready'))return;
  const lease=new AbortController(),ticket=++generation.current;controller.current=lease;
  setBusy(true);onActive(true);setStatus('');setCompletedAggregate('');
  try{
   const value=await workspace.prepareCloudAI(thread,revision,question,mode,lease.signal,media.length?{files:media,publicConfirmed:mediaConfirmed}:undefined,aggregateMode?aggregate??undefined:undefined,parentId);
   if(ticket!==generation.current||lease.signal.aborted)return;
   setPreview(value);if(value.kind==='redaction')setPublicText(value.value.question);
  }catch{if(ticket===generation.current){cancel();setStatus('Cloud setup unavailable. Nothing was sent for inference.');}}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 async function reviewPublic(){
  const ticket=generation.current;setBusy(true);
  try{
   await workspace.editPublicQuestion(publicText);
   const value=await workspace.reviewPublicQuestion();
   if(ticket===generation.current)setPreview(value);
  }catch{if(ticket===generation.current)setStatus('Public question invalid or review expired.');}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 async function approve(id:string){
  const ticket=generation.current;setBusy(true);
  try{const ok=await workspace.approveCloudAI(id);if(ticket===generation.current){setApproved(ok);if(!ok)setStatus('Approval expired or was denied.');}}
  catch{if(ticket===generation.current)setStatus('Approval unavailable.');}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 async function sendAggregate(id:string,phase:'proposal'|'result'){
  const ticket=generation.current;setBusy(true);
  try{
   if(phase==='proposal'){const value=await workspace.aggregateProposal(id);if(ticket===generation.current){setApproved(false);setPreview(value);}}
   else{const answer=await workspace.aggregateSend(id);if(ticket===generation.current){cancel();setCompletedAggregate(answer.text);setStatus('Provider commentary only; the exact reviewed aggregate is authoritative.');}}
  }catch{if(ticket===generation.current){cancel();setStatus('Aggregate unavailable or disclosure denied. No automatic retry.');}}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 async function send(id:string){
  const ticket=generation.current;setBusy(true);
  try{await workspace.sendCloudAI(id,value=>{if(ticket===generation.current)setPartial(old=>(old+value).slice(0,49152));});if(ticket===generation.current){cancel();setStatus('Response saved locally.');await onChanged();}}
  catch{if(ticket===generation.current){cancel();setStatus('Request did not complete. It may have reached the provider. Review again before retrying.');}}
  finally{if(ticket===generation.current)setBusy(false);}
 }
 if(!workspace.cloudAIAvailable)return null;
 return <section aria-label="Optional reviewed cloud inference">
  <p>Cloud is optional. Only independently public information may leave this device. History is excluded. Public media requires a separate capability gate and exact review.</p>
  {!preview&&<>{controlledMode===undefined&&<ChatControls mode={mode} disabled={disabled||busy} onChange={value=>{setMode(value);setAggregateMode(false);setAggregate(null);setMedia([]);setMediaConfirmed(false);setCompletedAggregate('');}}/>}
  {preferLocal(mode,workspace.aiState==='ready')&&<p>On-device model ready. Use Ask on device; no cloud review is needed.</p>}
  {workspace.cloudAggregateAvailable&&parentId===undefined&&mode==='cloud-only'&&<><label><input type="checkbox" checked={aggregateMode} disabled={disabled||busy} onChange={e=>{setAggregateMode(e.target.checked);setAggregate(null);setMedia([]);setMediaConfirmed(false);}}/>Use reviewed public aggregate</label>
  {aggregateMode&&<AggregateSelection workspace={workspace} onChange={setAggregate} disabled={disabled||busy}/>}</>}
  {workspace.cloudMediaAvailable&&mode==='cloud-only'&&!aggregateMode&&<><label>Public media (optional)<input type="file" multiple accept="image/jpeg,image/png,application/pdf,audio/wav,video/mp4" disabled={disabled||busy} onChange={e=>{setMedia(Array.from(e.currentTarget.files??[]));setMediaConfirmed(false);}}/></label>
   {media.length>0&&<label><input type="checkbox" checked={mediaConfirmed} disabled={disabled||busy} onChange={e=>setMediaConfirmed(e.target.checked)}/>Selected files are independently public or synthetic, nonpersonal and nonconfidential.</label>}</>}
  <button type="button" disabled={disabled||busy||!question.trim()||question.length>4000||preferLocal(mode,workspace.aiState==='ready')||(media.length>0&&!mediaConfirmed)||(aggregateMode&&!aggregate)} onClick={()=>void prepare()}>Open explicit online review</button></>}
  {preview?.kind==='redaction'&&<RedactionReview original={preview.value.original} question={publicText}
   onEdit={setPublicText} onReview={()=>{if(!busy)void reviewPublic();}} onCancel={cancel}/>}
  {preview?.kind==='review'&&preview.prepareRequired&&<button type="button" disabled={busy} onClick={()=>{
   const ticket=generation.current;setBusy(true);void workspace.preparePreferredAI().then(()=>{
    if(ticket===generation.current)setPreview(old=>old?.kind==='review'?{...old,prepareRequired:false}:old);
   }).catch(()=>{if(ticket===generation.current)setStatus('Preferred model preparation unavailable. No inference sent.');}).finally(()=>{if(ticket===generation.current)setBusy(false);});
  }}>Prepare exact preferred-mode model</button>}
  {preview?.kind==='review'&&!preview.prepareRequired&&!approved&&<div aria-busy={busy}><CloudReview reviewId={preview.value.id}
   candidate={preview.value.candidate} durationMs={preview.value.expiresInMs} uses={preview.value.budget.uses}
   maxBytes={preview.value.budget.bytes} providerHandling={preview.providerHandling}
   onApprove={()=>{if(!busy)void approve(preview.value.id);}} onEdit={cancel} onCancel={cancel}/></div>}
  {preview?.kind==='review'&&approved&&<button type="button" disabled={busy} onClick={()=>void send(preview.value.id)}>Send approved request</button>}
  {preview?.kind==='aggregate-review'&&!approved&&<AggregateReview candidate={preview.value.candidate} id={preview.value.id} providerHandling={preview.providerHandling} onApprove={()=>{if(!busy)void approve(preview.value.id);}} onCancel={cancel}/>}
  {preview?.kind==='aggregate-review'&&approved&&<button type="button" disabled={busy} onClick={()=>void sendAggregate(preview.value.id,preview.phase)}>{preview.phase==='proposal'?'Request public proposal':'Send separately approved aggregate'}</button>}
  {(busy||preview)&&<button type="button" onClick={cancel}>Stop and return to device only</button>}
  {partial&&<section aria-label="Uncommitted cloud response"><p>Generating — not yet saved</p><SafeMarkdown text={partial}/></section>}
  {completedAggregate&&<section aria-label="Completed aggregate commentary"><SafeMarkdown text={completedAggregate}/></section>}
  <p role="status">{status}</p>
 </section>;
}
