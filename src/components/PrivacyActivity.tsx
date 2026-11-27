import {useEffect,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
type Activity=Awaited<ReturnType<LocalWorkspace['privacyActivity']>>;
export function PrivacyActivity({workspace}:{workspace:LocalWorkspace}){
 const [rows,setRows]=useState<Activity>([]),[open,setOpen]=useState(false),[status,setStatus]=useState('');
 useEffect(()=>{if(!open)return;let current=true;setRows([]);setStatus('Loading local activity…');
  void workspace.privacyActivity().then(value=>{if(current){setRows(value.slice(0,100));setStatus(value.length?'Showing latest local events.':'No recorded events.');}}).catch(()=>{if(current)setStatus('Activity unavailable.');});
  return()=>{current=false;};
 },[workspace,open]);
 return <section aria-label="Privacy activity"><button type="button" aria-expanded={open} onClick={()=>{setRows([]);setOpen(v=>!v);}}>Privacy activity</button>
  {open&&<><p role="status">{status}</p><ul>{rows.map((row,i)=><li key={i}><time dateTime={new Date(row.timestamp).toISOString()}>{new Date(row.timestamp).toLocaleString()}</time> · {row.category} · {row.outcome} · {row.reason}</li>)}</ul></>}
 </section>;
}
