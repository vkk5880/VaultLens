import type {LiveState} from '../core/ai/live-session';
export function LivePanel({state='IDLE',onStop}:{state?:LiveState;onStop?:()=>void}={}){
 const active=state==='CONNECTING'||state==='ACTIVE'||state==='STOPPING';
 return <section aria-label="Gemini Live"><h3>Gemini Live (optional)</h3>{!onStop?<p>Disabled: approved audio transport, tool response and browser teardown evidence are required. Use local text or verified local speech instead.</p>:<><p role="status">{state} · microphone off unless separately authorized</p>{active&&<button type="button" onClick={onStop}>Stop Live session</button>}</>}</section>;
}
