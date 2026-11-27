import {useState} from 'react';
import {readPayload} from '../core/policy/payload';
import type {FrozenPayload} from '../core/policy/payload';

type Props=Readonly<{candidate:FrozenPayload;durationMs:number;uses:number;maxBytes:number;
 providerHandling:string;onApprove:()=>void;onCancel:()=>void;onEdit:()=>void}>;
export function CloudReview(props:Props){
 return <Review key={props.candidate.serialized} {...props}/>;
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
   {item.base64.length} encoded characters</li>)}</ul>
  <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>
   I confirm this is independently public or synthetic, nonpersonal and nonconfidential information.</label>
  <div><button type="button" disabled={!confirmed} onClick={()=>{setConfirmed(false);onApprove();}}>Approve exact request</button>
   <button type="button" onClick={()=>{setConfirmed(false);onEdit();}}>Edit</button>
   <button type="button" onClick={()=>{setConfirmed(false);onCancel();}}>Cancel</button></div>
 </section>;
}
