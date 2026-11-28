import type { effectiveConfig } from '../core/policy/config-snapshot';
type Status=ReturnType<typeof effectiveConfig>;
export function ConfigStatus({status,canRefresh=false,refreshing=false,refreshMessage='',onRefresh}:{
 status:Status;canRefresh?:boolean;refreshing?:boolean;refreshMessage?:string;onRefresh?:()=>void;
}){
 return <section aria-label="Routing configuration">
  <p>Configuration: {status.source}</p>
  <p>Cloud: {status.cloud?'eligible for review':'disabled'}</p>
  <p>Remote kill / emergency local: {status.config.emergency_local_only?'active':'inactive'}. Gated off (F09 / P1): search=off, urlContext=off, live=off, sync=off.</p>
  <p>Last refresh: {status.fetchedAt===null?'Not fetched':new Date(status.fetchedAt).toISOString()}</p>
  {canRefresh&&onRefresh&&<button type="button" disabled={refreshing} onClick={onRefresh}>Refresh routing configuration</button>}
  {refreshMessage&&<p role="status">{refreshMessage}</p>}
 </section>;
}