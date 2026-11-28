import {useEffect,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {ExecutionTrace} from '../core/ai/execution-trace';

type RoutingStatus=Awaited<ReturnType<LocalWorkspace['routingStatus']>>;

export function ExecutionInspector({workspace,id,revision}:{workspace:LocalWorkspace;id:string;revision:number}){
 const [trace,setTrace]=useState<ExecutionTrace|null>(null);
 const [config,setConfig]=useState<RoutingStatus|null>(null);
 useEffect(()=>{
  let current=true;
  setTrace(null);
  void workspace.executionTrace(id,revision).then(t=>{if(current)setTrace(t);}).catch(()=>{});
  if(typeof workspace.routingStatus==='function'){
   void workspace.routingStatus().then(status=>{if(current)setConfig(status);}).catch(()=>{if(current)setConfig(null);});
  }
  return()=>{current=false;};
 },[workspace,id,revision]);
 return <details aria-label="Execution inspector details">
  <summary>Execution inspector</summary>
  <dl>
   <dt>Requested mode</dt><dd>{trace?.requested??'Not recorded'}</dd>
   <dt>Effective mode</dt><dd>{trace?.effective??'Unknown'}</dd>
   <dt>Observed inference source</dt><dd>{trace?.observed??'UNKNOWN'}</dd>
   <dt>Route reason</dt><dd>{trace?.routeReason??'Not recorded'}</dd>
   <dt>First-chunk latency</dt><dd>{trace?.firstChunkMs==null?'Unavailable':trace.firstChunkMs+' ms'}</dd>
   <dt>Measured inference time</dt><dd>{trace?.elapsedMs==null?'Unavailable':trace.elapsedMs+' ms'}</dd>
   <dt>Budget status</dt><dd>{trace?.budgetStatus??'Unknown'}</dd>
   <dt>Redaction status</dt><dd>{trace?.redactionStatus??'Unknown'}</dd>
   <dt>Outcome status</dt><dd>{trace?.outcomeStatus??'Unknown'}</dd>
   <dt>Local synthesis</dt><dd>{trace?trace.synthesis?'Yes':'No':'Unknown'}</dd>
   <dt>Attachment refs</dt><dd>{trace?.attachmentRefs?.length?trace.attachmentRefs.join(', '):'None'}</dd>
   <dt>Routing config</dt><dd>{config?config.source+(config.cloud?' (cloud eligible for review)':' (cloud disabled)'):'Unavailable'}</dd>
  </dl>
  <p>Only metadata from the latest completed execution in this session is available. No inferred engine, raw prompts, hidden reasoning, or payloads are displayed.</p>
 </details>;
}