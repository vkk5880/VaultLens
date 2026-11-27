import {useEffect,useState} from 'react';
import type {ReviewSession,ReviewState} from '../core/policy/review-session';
import {readPayload} from '../core/policy/payload';
import type {FrozenPayload} from '../core/policy/payload';

type Props=Readonly<{candidate:FrozenPayload;durationMs:number;uses:number;maxBytes:number;
 providerHandling:string;reviewId?:string;onApprove:()=>void;onCancel:()=>void;onEdit:()=>void}>;
export function CloudReview(props:Props){
 return <Review key={props.reviewId??props.candidate.serialized} {...props}/>;
}
function Review({candidate,durationMs,uses,maxBytes,providerHandling,onApprove,onCancel,onEdit}:Props){
 const [confirmed,setConfirmed]=useState(false);
 const payload=readPayload(candidate);
 return <section aria-label="Cloud request review">
  <h2>Review before sending</h2>
  <p>Destination: {payload.destination}. Model: {payload.model}.</p>
  <p>{candidate.bytes} app-controlled UTF-8 bytes. Up to {uses} sends, {maxBytes} cumulative bytes,
   expires within {Math.floor(durationMs/1000)} seconds.</p>
  <p>{providerHandling}</p>
  <p>Cloud providers may process or retain data separately. Grounding may generate provider queries.
   The preview describes app-controlled input, not SDK wire bytes.</p>
  <details open><summary>Exact text, history, tools, configuration and attachment bytes</summary>
   <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{candidate.serialized}</pre>
  </details>
  <ul>{payload.attachments.map((item,index)=><li key={index}>{item.filename}: {item.mime},
   {atob(item.base64).length} decoded bytes; {item.base64.length} encoded characters.
   {(item.mime==='image/jpeg'||item.mime==='image/png')&&<img alt={'Reviewed attachment '+(index+1)}
    src={'data:'+item.mime+';base64,'+item.base64} style={{maxWidth:'100%',maxHeight:240,objectFit:'contain'}}/>}
   </li>)}</ul>
  <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
   I confirm this is independently public or synthetic, nonpersonal and nonconfidential information.</label>
  <div><button type="button" disabled={!confirmed} onClick={()=>{setConfirmed(false);onApprove();}}>Approve exact request</button>
   <button type="button" onClick={()=>{setConfirmed(false);onEdit();}}>Edit</button>
   <button type="button" onClick={()=>{setConfirmed(false);onCancel();}}>Cancel</button></div>
 </section>;
}

/** Workspace consumes this local review state; approval never initiates a send by itself. */
export function CloudReviewSession({session,reviewId,providerHandling,onApproved,onEdit,onClosed}:{
 session:ReviewSession;reviewId:string;providerHandling:string;onApproved:()=>void;onEdit:()=>void;onClosed:()=>void
}){
 const [state,setState]=useState<ReviewState>(()=>session.state());
 const [busy,setBusy]=useState(false);
 useEffect(()=>{
  const refresh=()=>setState(session.state());
  refresh();const timer=setInterval(refresh,250);
  return()=>clearInterval(timer);
 },[session,reviewId]);
 if(state.status==='closed')return <p role="status">Review expired or was revoked. Prepare a new request.</p>;
 if(state.status==='approved')return <p role="status">Exact request approved. No automatic send.</p>;
 if(state.id!==reviewId)return <p role="status">Request changed. Review the new request.</p>;
 return <div aria-busy={busy}>
  <CloudReview reviewId={state.id} candidate={state.candidate} durationMs={state.expiresInMs}
   uses={state.budget.uses} maxBytes={state.budget.bytes} providerHandling={providerHandling}
   onApprove={()=>{if(busy)return;setBusy(true);void session.approve(reviewId,true).then(ok=>{
    setState(session.state());if(ok)onApproved();
   }).finally(()=>setBusy(false));}}
   onCancel={()=>{session.close();setState(session.state());onClosed();}}
   onEdit={()=>{session.close();setState(session.state());onEdit();}}/>
 </div>;
}
