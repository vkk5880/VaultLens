import {useState} from 'react';
import type {LiveSpec} from '../core/policy/live-consent';
export function LiveConsent({spec,disabled,onConfirm,onCancel}:{spec:LiveSpec;disabled:boolean;onConfirm:()=>void;onCancel:()=>void}){
 const [approved,setApproved]=useState(false);
 return <section aria-label="Live session consent"><h3>Public or synthetic audio only</h3><p>Cloud audio will reach {spec.backend} using {spec.model}. This optional session may use provider quota; free access is not assumed. No private speech, Vault data, or history is approved. Muting cannot recall transmitted audio.</p><p>Maximum session: {Math.floor(spec.durationMs/1000)} seconds. No automatic resume. General microphone capture is not enabled.</p>
 <label><input type="checkbox" checked={approved} disabled={disabled} onChange={e=>setApproved(e.target.checked)}/>I confirm the reviewed public or synthetic audio and this session scope.</label>
 <button type="button" disabled={disabled||!approved} onClick={()=>{setApproved(false);onConfirm();}}>Start approved session</button><button type="button" onClick={onCancel}>Cancel</button></section>;
}
