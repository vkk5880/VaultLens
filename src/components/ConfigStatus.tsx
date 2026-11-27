import type { effectiveConfig } from '../core/policy/config-snapshot';
type Status=ReturnType<typeof effectiveConfig>;
export function ConfigStatus({status}:{status:Status}){
 return <section aria-label="Routing configuration">
  <p>Configuration: {status.source}</p>
  <p>Cloud: {status.cloud?'eligible for review':'disabled'}</p>
  <p>Last refresh: {status.fetchedAt===null?'Not fetched':new Date(status.fetchedAt).toISOString()}</p>
 </section>;
}
