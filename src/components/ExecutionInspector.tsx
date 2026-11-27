import {useEffect,useState} from 'react';
import type {LocalWorkspace} from '../core/knowledge/local-workspace';
import type {ExecutionTrace} from '../core/ai/execution-trace';
export function ExecutionInspector({workspace,id,revision}:{workspace:LocalWorkspace;id:string;revision:number}){
 const [trace,setTrace]=useState<ExecutionTrace|null>(null);
 useEffect(()=>{let current=true;setTrace(null);void workspace.executionTrace(id,revision).then(t=>{if(current)setTrace(t);}).catch(()=>{});return()=>{current=false;};},[workspace,id,revision]);
 return <details><summary>Execution inspector</summary>
 <dl><dt>Requested mode</dt><dd>{trace?.requested??'Not recorded'}</dd><dt>Effective mode</dt><dd>{trace?.effective??'Unknown'}</dd>
 <dt>Observed inference source</dt><dd>{trace?.observed??'UNKNOWN'}</dd><dt>Measured inference time</dt><dd>{trace?.elapsedMs==null?'Unavailable':trace.elapsedMs+' ms'}</dd>
 <dt>Local synthesis</dt><dd>{trace?trace.synthesis?'Yes':'No':'Unknown'}</dd></dl>
 <p>Only metadata from the latest completed execution in this session is available. No inferred engine, prompts or payloads are displayed.</p></details>;
}
