import {LivePanel} from './LivePanel';
import {ConfigStatus} from './ConfigStatus';
import {useEffect,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
export function Settings({workspace}:{workspace:LocalWorkspace}){
 const [state,setState]=useState(workspace.strictState),[busy,setBusy]=useState(false);
 const [config,setConfig]=useState<Awaited<ReturnType<LocalWorkspace['routingStatus']>>|null>(null);
 const [refreshing,setRefreshing]=useState(false),[refreshMsg,setRefreshMsg]=useState('');
 useEffect(()=>{let current=true;void workspace.routingStatus().then(value=>{if(current)setConfig(value);}).catch(()=>{if(current)setConfig(null);});return()=>{current=false;};},[workspace,state,refreshing]);
 const [theme,setTheme]=useState<'system'|'light'|'dark'>('system');
 useEffect(()=>{
  const timer=window.setInterval(()=>setState(workspace.strictState),400);
  return()=>window.clearInterval(timer);
 },[workspace]);
 useEffect(()=>{
  const previous=document.documentElement.style.colorScheme;
  document.documentElement.style.colorScheme=theme==='system'?'light dark':theme;
  return()=>{document.documentElement.style.colorScheme=previous;};
 },[theme]);
 return <section aria-label="Privacy and appearance settings">
  <h2>Settings</h2>
  <p role="status">Device Only: {state==='STRICT_READY'?'on — verified by host':state==='ONLINE_ALLOWED'?'off — authorized session':'on — teardown or setup pending'}</p>
  <button type="button" disabled={busy||state==='STRICT_READY'} onClick={()=>{
   setBusy(true);void workspace.enforceDeviceOnly().then(setState).catch(()=>setState('STRICT_PENDING')).finally(()=>setBusy(false));
  }}>Return to Device Only</button>
  {state==='STRICT_READY'&&<p>Device Only is verified active. All cloud, sync, search grounding, Live, and local-speech P1 gates remain off.</p>}
  <p>Online access requires a separate explicit review or setup. Vault locking is independent. Free quota: not verified here.</p>
  <label>Appearance<select value={theme} onChange={event=>setTheme(event.target.value as typeof theme)}><option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
  {config&&<ConfigStatus status={config} canRefresh={workspace.configRefreshAvailable} refreshing={refreshing||busy} refreshMessage={refreshMsg} onRefresh={()=>{
   if(refreshing||busy||!workspace.configRefreshAvailable)return;
   setRefreshing(true);setRefreshMsg('');
   void workspace.refreshRoutingConfig(AbortSignal.timeout(30000))
    .then(()=>{setRefreshMsg('Routing configuration refreshed and Device Only restored.');})
    .catch(()=>{setRefreshMsg('Routing configuration refresh unavailable or throttled.');})
    .finally(()=>setRefreshing(false));
  }}/>}
  <LivePanel/>
  <p>Language: English. Motion follows the system preference.</p>
 </section>;
}
