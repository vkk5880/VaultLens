import {useEffect,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
export function InferenceStatus({workspace}:{workspace:LocalWorkspace}){
 const snapshot=()=>({strict:workspace.strictState,device:workspace.aiState,online:workspace.cloudAIAvailable,connected:typeof navigator!=='undefined'&&navigator.onLine});
 const [state,setState]=useState(snapshot);
 useEffect(()=>{const timer=setInterval(()=>setState(snapshot()),500);return()=>clearInterval(timer);},[workspace]);
 return <section aria-label="Inference availability"><p>Privacy: {state.strict==='STRICT_READY'?'Device Only verified':state.strict==='ONLINE_ALLOWED'?'Explicit online session':'Device Only requested; readiness pending'}</p>
 <p>Device model: {state.device}. Connectivity: {state.connected?'browser reports connected':'offline'}. Cloud capability: {state.online?'verified release capability; review still required':'disabled'}.</p></section>;
}
